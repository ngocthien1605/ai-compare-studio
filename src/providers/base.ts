import * as os from 'node:os';
import { runToCompletion, startProcess, LineSplitter, type ProcessResult, type RunningProcess } from '../infrastructure/process/runner';
import { resolveLaunch, type LaunchSpec } from '../infrastructure/process/resolve';
import type { AccessLevel, AgentEvent, ProviderCapabilities, ProviderStatus, SecurityPosture, UsageMetrics } from '../core/types';

export interface AdapterContext {
  /** Path configured by the user (machine-scoped setting). */
  executablePath?: string;
  env?: NodeJS.ProcessEnv;
  extraDirs?: string[];
}

export interface ExecInput {
  prompt: string;
  cwd: string;
  access: AccessLevel;
  model?: string;
  /** Provider session to continue (only used when the adapter supports resume). */
  resumeSessionId?: string;
  /** Keep the provider-side session on disk so that it can be resumed. Default false. */
  persistSession?: boolean;
  /** Custom agents with inputMode "file": path of the prompt file written by the orchestrator. */
  promptFilePath?: string;
  /** Claude-style tool allow list for implementation runs. */
  allowedTools?: string[];
  /** Provider can only run with every tool approved (Copilot, PI, Grok). The orchestrator sets this after an explicit opt-in. */
  allowUnrestricted?: boolean;
}

export interface ExecutionRequest {
  args: string[];
  stdin?: string;
  env: Record<string, string | undefined>;
  /** Only pass a minimal set of environment variables (custom agents). */
  minimalEnv?: boolean;
  security: SecurityPosture;
  /** Provider-specific changes made to the prompt. */
  transformations: string[];
  /** Command line with the prompt text removed, safe to log. */
  displayArgs: string[];
}

export class UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedError';
  }
}

export interface OutputParser {
  /** Feed raw stdout text. Returns zero or more normalised events. */
  feed(chunk: string): AgentEvent[];
  /** Called once when the process ended. */
  end(): AgentEvent[];
}

export interface ExecutionHandle {
  pid: number | undefined;
  done: Promise<ProcessResult>;
  cancel(reason?: 'cancel' | 'timeout'): Promise<void>;
}

export interface ExecuteHooks {
  onEvent(e: AgentEvent): void;
  onRawStdout?(chunk: string): void;
  onStderr?(chunk: string): void;
}

export interface FailureClassification {
  kind: 'auth' | 'other';
  message: string;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly docsUrl: string;
  readonly installHint: string;
  readonly loginHint: string;
  readonly isCustom: boolean;
  /** Command name searched on PATH. */
  readonly commandName: string;

  getCapabilities(): ProviderCapabilities;
  detectInstallation(ctx: AdapterContext): Promise<{ installed: boolean; launch?: LaunchSpec; error?: string }>;
  getVersion(launch: LaunchSpec): Promise<string | undefined>;
  getAuthenticationStatus(launch: LaunchSpec, ctx?: AdapterContext): Promise<ProviderStatus['auth']>;
  validateConfiguration(ctx: AdapterContext): Promise<{ ok: boolean; problems: string[] }>;
  listModels(launch?: LaunchSpec): Promise<ProviderStatus['models']>;
  buildExecutionRequest(input: ExecInput): ExecutionRequest;
  createParser(): OutputParser;
  execute(launch: LaunchSpec, input: ExecInput, request: ExecutionRequest, hooks: ExecuteHooks): ExecutionHandle;
  /** "No streaming protocol" providers still pass through the parser; this extracts the final metrics. */
  getUsageMetrics(events: AgentEvent[]): UsageMetrics | undefined;
  getHealthStatus(status: Pick<ProviderStatus, 'installed' | 'auth' | 'enabled'>): ProviderStatus['health'];
  classifyFailure(stdoutTail: string, stderr: string, exitCode: number | null): FailureClassification | undefined;
}

export function versionFrom(text: string): string | undefined {
  return /\d+\.\d+\.\d+(?:[-+][\w.]+)?/.exec(text)?.[0];
}

/** Parser base for JSON Lines: splits on LF, tolerates garbage lines. */
export abstract class JsonlParser implements OutputParser {
  private readonly splitter = new LineSplitter();
  feed(chunk: string): AgentEvent[] {
    return this.splitter.push(chunk).flatMap((l) => this.handleLine(l));
  }
  end(): AgentEvent[] {
    return [...this.splitter.flush().flatMap((l) => this.handleLine(l)), ...this.finish()];
  }
  protected finish(): AgentEvent[] {
    return [];
  }
  private handleLine(line: string): AgentEvent[] {
    if (!line.trim()) return [];
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      return [{ kind: 'warning', message: `Unparseable output line: ${line.slice(0, 120)}` }];
    }
    if (typeof obj !== 'object' || obj === null) return [];
    try {
      return this.handle(obj as Record<string, unknown>);
    } catch (e) {
      return [{ kind: 'warning', message: `Could not interpret an event: ${e instanceof Error ? e.message : String(e)}` }];
    }
  }
  protected abstract handle(o: Record<string, unknown>): AgentEvent[];
}

export class PlainTextParser implements OutputParser {
  feed(chunk: string): AgentEvent[] {
    return chunk ? [{ kind: 'text-delta', text: chunk }] : [];
  }
  end(): AgentEvent[] {
    return [];
  }
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
export const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

export function shorten(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export abstract class BaseAdapter implements ProviderAdapter {
  abstract readonly id: string;
  abstract readonly displayName: string;
  abstract readonly docsUrl: string;
  abstract readonly installHint: string;
  abstract readonly loginHint: string;
  readonly isCustom: boolean = false;
  abstract readonly commandName: string;

  abstract getCapabilities(): ProviderCapabilities;
  abstract buildExecutionRequest(input: ExecInput): ExecutionRequest;
  abstract createParser(): OutputParser;

  protected versionArgs(): string[] {
    return ['--version'];
  }

  async detectInstallation(ctx: AdapterContext): Promise<{ installed: boolean; launch?: LaunchSpec; error?: string }> {
    try {
      const launch = resolveLaunch(this.commandName, {
        explicitPath: ctx.executablePath || undefined,
        env: ctx.env,
        extraDirs: ctx.extraDirs,
      });
      if (!launch) {
        return { installed: false, error: ctx.executablePath ? `Configured path not found: ${ctx.executablePath}` : `"${this.commandName}" was not found on PATH.` };
      }
      return { installed: true, launch };
    } catch (e) {
      return { installed: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async getVersion(launch: LaunchSpec): Promise<string | undefined> {
    const r = await runToCompletion({ launch, args: this.versionArgs(), cwd: os.tmpdir() }, 20000);
    return r.exitCode === 0 ? versionFrom(r.stdout + r.stderr) : undefined;
  }

  async getAuthenticationStatus(_launch: LaunchSpec, _ctx?: AdapterContext): Promise<ProviderStatus['auth']> {
    return { state: 'unknown', detail: 'This CLI has no documented non-interactive login check. A failed run will report the problem.' };
  }

  async validateConfiguration(ctx: AdapterContext): Promise<{ ok: boolean; problems: string[] }> {
    const d = await this.detectInstallation(ctx);
    return d.installed ? { ok: true, problems: [] } : { ok: false, problems: [d.error ?? 'Not installed'] };
  }

  async listModels(_launch?: LaunchSpec): Promise<ProviderStatus['models']> {
    return { supported: false, list: [], note: 'This CLI does not list models non-interactively. Type a model name or leave it empty for the CLI default.' };
  }

  execute(launch: LaunchSpec, input: ExecInput, request: ExecutionRequest, hooks: ExecuteHooks): ExecutionHandle {
    const parser = this.createParser();
    const proc: RunningProcess = startProcess(
      { launch, args: request.args, cwd: input.cwd, env: request.env, stdin: request.stdin, minimalEnv: request.minimalEnv },
      {
        onStdout: (chunk) => {
          hooks.onRawStdout?.(chunk);
          for (const e of parser.feed(chunk)) hooks.onEvent(e);
        },
        onStderr: (c) => hooks.onStderr?.(c),
      },
    );
    const done = proc.done.then((r) => {
      for (const e of parser.end()) hooks.onEvent(e);
      return r;
    });
    return { pid: proc.pid, done, cancel: (reason) => proc.kill(reason) };
  }

  getUsageMetrics(events: AgentEvent[]): UsageMetrics | undefined {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e?.kind === 'usage') return e.usage;
    }
    return undefined;
  }

  getHealthStatus(s: Pick<ProviderStatus, 'installed' | 'auth' | 'enabled'>): ProviderStatus['health'] {
    const checkedAt = new Date().toISOString();
    if (!s.enabled) return { state: 'disabled', message: 'Disabled in settings.', checkedAt };
    if (!s.installed) return { state: 'missing', message: `Not installed. ${this.installHint}`, checkedAt };
    if (s.auth.state === 'unauthenticated') return { state: 'needs-setup', message: `Not signed in. ${this.loginHint}`, checkedAt };
    if (s.auth.state === 'unknown')
      return { state: 'unverified', message: `Installed, but sign-in cannot be checked without sending a request. ${this.loginHint} Press "Test connection" or run once to confirm.`, checkedAt };
    return { state: 'ready', message: 'Ready.', checkedAt };
  }

  classifyFailure(stdoutTail: string, stderr: string, _exitCode: number | null): FailureClassification | undefined {
    const text = stdoutTail + '\n' + stderr;
    if (/not (?:logged|signed) in|no authentication information|unauthori[sz]ed|please (?:log|sign) ?in|invalid api key|401/i.test(text)) {
      return { kind: 'auth', message: `${this.displayName} is not signed in. ${this.loginHint}` };
    }
    return undefined;
  }
}
