import * as os from 'node:os';
import { findExecutable, toLaunchSpec, type LaunchSpec } from '../process/resolve';
import { runToCompletion } from '../process/runner';

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

let cachedLaunch: LaunchSpec | undefined;

export function gitLaunch(): LaunchSpec {
  if (cachedLaunch) return cachedLaunch;
  const exe = findExecutable('git');
  if (!exe) throw new Error('Git was not found on PATH. Install Git for Windows: https://git-scm.com/download/win');
  cachedLaunch = toLaunchSpec(exe);
  return cachedLaunch;
}

export async function git(cwd: string, args: string[], timeoutMs = 60000): Promise<GitResult> {
  const r = await runToCompletion({ launch: gitLaunch(), args: ['-c', 'core.quotepath=off', ...args], cwd, env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, timeoutMs);
  return { ok: r.exitCode === 0, stdout: r.stdout, stderr: r.stderr || r.spawnError || '', exitCode: r.exitCode };
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).stdout.trim() === 'true';
  } catch {
    return false;
  }
}

export async function repoRoot(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', '--show-toplevel']);
  return r.ok ? r.stdout.trim() : undefined;
}

export async function headCommit(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.stdout.trim() : undefined;
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return r.ok ? r.stdout.trim() : undefined;
}

export async function statusPorcelain(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['status', '--porcelain']);
  return r.ok ? r.stdout.split('\n').filter(Boolean) : [];
}

export const tmpDir = os.tmpdir();
