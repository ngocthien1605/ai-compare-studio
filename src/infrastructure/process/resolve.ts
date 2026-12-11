import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface LaunchSpec {
  /** Absolute path that is actually spawned (never a shell). */
  command: string;
  /** Arguments that must come before the caller's own arguments (for example the JS file of an npm shim). */
  prefixArgs: string[];
  /** Extra environment needed for the launch (for example ELECTRON_RUN_AS_NODE when node itself is Code.exe). */
  env: Record<string, string>;
  /** The file the user would call, for display. */
  resolvedFrom: string;
  kind: 'exe' | 'node-shim' | 'script';
}

export interface ResolveOptions {
  /** Explicit path from settings. Wins over PATH search. */
  explicitPath?: string;
  /** Extra folders searched after PATH. */
  extraDirs?: string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function defaultExtraDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const home = os.homedir();
  if (platform === 'win32') {
    return [
      path.join(home, '.local', 'bin'),
      path.join(home, '.grok', 'bin'),
      env.APPDATA ? path.join(env.APPDATA, 'npm') : '',
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'nodejs') : '',
      env.ProgramFiles ? path.join(env.ProgramFiles, 'nodejs') : '',
    ].filter(Boolean);
  }
  return [path.join(home, '.local', 'bin'), path.join(home, '.grok', 'bin'), '/usr/local/bin', path.join(home, '.npm-global', 'bin')];
}

/** Find an executable by name using PATH x PATHEXT plus extra folders. Returns an absolute path or undefined. */
export function findExecutable(name: string, opts: ResolveOptions = {}): string | undefined {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (opts.explicitPath) return isFile(opts.explicitPath) ? path.resolve(opts.explicitPath) : undefined;
  const sep = platform === 'win32' ? ';' : ':';
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = [...pathVar.split(sep).filter(Boolean), ...(opts.extraDirs ?? defaultExtraDirs(platform, env))];
  // On Windows prefer .exe, then .cmd/.bat shims. A bare name or .ps1 is never launched.
  const exts = platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Parse an npm-generated .cmd shim and return the JS entry it launches. */
export function parseNpmShim(shimText: string, shimPath: string): { script: string; localNode?: string } | undefined {
  const m = /"%dp0%\\?([^"\r\n]+?\.(?:c|m)?js)"/i.exec(shimText) ?? /"%~dp0\\?([^"\r\n]+?\.(?:c|m)?js)"/i.exec(shimText);
  if (!m?.[1]) return undefined;
  const dir = path.dirname(shimPath);
  const script = path.resolve(dir, m[1].replace(/\\/g, path.sep));
  const localNode = path.join(dir, 'node.exe');
  return { script, localNode: isFile(localNode) ? localNode : undefined };
}

export function findNode(opts: ResolveOptions = {}): { command: string; env: Record<string, string> } {
  const found = findExecutable('node', { ...opts, explicitPath: undefined });
  if (found) return { command: found, env: {} };
  // Inside the VS Code extension host process.execPath is Code.exe; ELECTRON_RUN_AS_NODE makes it behave like node.
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/**
 * Turn a resolved executable into something Node can spawn without a shell.
 * .exe is used directly. npm .cmd shims are resolved to "node <script.js>". Anything else is refused.
 */
export function toLaunchSpec(exePath: string, opts: ResolveOptions = {}): LaunchSpec {
  const ext = path.extname(exePath).toLowerCase();
  if (ext === '.cmd' || ext === '.bat') {
    const text = fs.readFileSync(exePath, 'utf8');
    const shim = parseNpmShim(text, exePath);
    if (!shim) {
      throw new Error(`"${exePath}" is a batch file that does not look like an npm shim. Point the provider path setting at the real .exe or .js entry point instead.`);
    }
    const node = shim.localNode ? { command: shim.localNode, env: {} } : findNode(opts);
    return { command: node.command, prefixArgs: [shim.script], env: node.env, resolvedFrom: exePath, kind: 'node-shim' };
  }
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const node = findNode(opts);
    return { command: node.command, prefixArgs: [exePath], env: node.env, resolvedFrom: exePath, kind: 'node-shim' };
  }
  if (ext === '.ps1') throw new Error('PowerShell scripts are not launched directly. Use the .cmd or .exe next to it.');
  return { command: exePath, prefixArgs: [], env: {}, resolvedFrom: exePath, kind: 'exe' };
}

export function resolveLaunch(name: string, opts: ResolveOptions = {}): LaunchSpec | undefined {
  const exe = findExecutable(name, opts);
  if (!exe) return undefined;
  return toLaunchSpec(exe, opts);
}
