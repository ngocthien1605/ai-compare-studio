import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { childEnv } from '../security/env';
import type { LaunchSpec } from './resolve';

export interface SpawnSpec {
  launch: LaunchSpec;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  /** Text written to stdin, then stdin is closed. */
  stdin?: string;
  /** Pass only a short list of safe variables plus the ones in env. */
  minimalEnv?: boolean;
  /** Hard cap for bytes kept per stream. Output beyond it is dropped (and flagged). */
  maxBytes?: number;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  /** Set when the process could not start at all (ENOENT, EACCES ...). */
  spawnError?: string;
  stderr: string;
  truncated: boolean;
  killedBy?: 'cancel' | 'timeout' | undefined;
}

export interface RunningProcess {
  pid: number | undefined;
  done: Promise<ProcessResult>;
  /** Kill the process and all its descendants. */
  kill(reason?: 'cancel' | 'timeout'): Promise<void>;
}

export interface ProcessCallbacks {
  /** Raw decoded stdout chunk. Splitting into lines is the caller's job (see LineSplitter). */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

/** Splits a stream on LF only (a trailing CR is dropped). U+2028/2029 stay inside the line, as JSONL requires. */
export class LineSplitter {
  private buf = '';
  push(chunk: string): string[] {
    this.buf += chunk;
    const out: string[] = [];
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      let line = this.buf.slice(0, idx);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      out.push(line);
      this.buf = this.buf.slice(idx + 1);
    }
    return out;
  }
  flush(): string[] {
    const rest = this.buf.endsWith('\r') ? this.buf.slice(0, -1) : this.buf;
    this.buf = '';
    return rest ? [rest] : [];
  }
}

export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): Promise<void> {
  return new Promise((resolve) => {
    const pid = child.pid;
    if (!pid || child.exitCode !== null) return resolve();
    if (platform === 'win32') {
      // /T kills descendants, /F forces. Arguments are an array: no shell is involved.
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          /* already gone */
        }
      }
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
        resolve();
      }, 2000).unref();
    }
  });
}

export function startProcess(spec: SpawnSpec, cb: ProcessCallbacks = {}): RunningProcess {
  const maxBytes = spec.maxBytes ?? 32 * 1024 * 1024;
  let killedBy: 'cancel' | 'timeout' | undefined;
  let truncated = false;
  let stderrBuf = '';
  let spawnError: string | undefined;

  const env = childEnv({ ...spec.launch.env, ...spec.env }, spec.minimalEnv);
  let child: ChildProcess;
  try {
    child = spawn(spec.launch.command, [...spec.launch.prefixArgs, ...spec.args], {
      cwd: spec.cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { pid: undefined, kill: async () => undefined, done: Promise.resolve({ exitCode: null, signal: null, spawnError: msg, stderr: '', truncated: false }) };
  }

  const outDec = new StringDecoder('utf8');
  const errDec = new StringDecoder('utf8');
  let outBytes = 0;
  child.stdout?.on('data', (b: Buffer) => {
    outBytes += b.length;
    if (outBytes > maxBytes) {
      truncated = true;
      return;
    }
    cb.onStdout?.(outDec.write(b));
  });
  child.stderr?.on('data', (b: Buffer) => {
    const s = errDec.write(b);
    if (stderrBuf.length < 256 * 1024) stderrBuf += s;
    cb.onStderr?.(s);
  });

  const done = new Promise<ProcessResult>((resolve) => {
    let settled = false;
    const finish = (r: Partial<ProcessResult>) => {
      if (settled) return;
      settled = true;
      const tail = outDec.end();
      if (tail) cb.onStdout?.(tail);
      resolve({ exitCode: null, signal: null, stderr: stderrBuf, truncated, killedBy, spawnError, ...r });
    };
    child.on('error', (err) => {
      spawnError = err.message;
      finish({ spawnError: err.message });
    });
    // 'close' fires after stdio streams ended, so all output has been delivered.
    child.on('close', (code, signal) => finish({ exitCode: code, signal }));
  });

  if (spec.stdin !== undefined && child.stdin) {
    child.stdin.on('error', () => undefined); // EPIPE when the CLI exits early
    child.stdin.end(spec.stdin, 'utf8');
  } else child.stdin?.end();

  return {
    pid: child.pid,
    done,
    async kill(reason: 'cancel' | 'timeout' = 'cancel') {
      killedBy ??= reason;
      await killTree(child);
    },
  };
}

/** Run a short command to completion and capture its output (for --version, status checks, git). */
export async function runToCompletion(spec: SpawnSpec, timeoutMs = 20000): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; spawnError?: string }> {
  let stdout = '';
  const proc = startProcess(spec, { onStdout: (c) => (stdout += c) });
  const timer = setTimeout(() => void proc.kill('timeout'), timeoutMs);
  const r = await proc.done;
  clearTimeout(timer);
  return { stdout, stderr: r.stderr, exitCode: r.exitCode, timedOut: r.killedBy === 'timeout', spawnError: r.spawnError };
}
