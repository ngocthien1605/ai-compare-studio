import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { assertSafeId, isInside } from '../infrastructure/security/paths';
import { redactSecrets } from '../infrastructure/security/redact';
import { git } from '../infrastructure/git/git';
import { findExecutable, toLaunchSpec } from '../infrastructure/process/resolve';
import { startProcess } from '../infrastructure/process/runner';
import type { ImplementationResult, WorktreeRef } from './types';

export interface RepoInfo {
  isRepo: boolean;
  root?: string;
  branch?: string;
  head?: string;
  dirtyFiles: string[];
  warnings: string[];
}

export async function inspectRepo(cwd: string): Promise<RepoInfo> {
  const info: RepoInfo = { isRepo: false, dirtyFiles: [], warnings: [] };
  const top = await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => undefined);
  if (!top?.ok) {
    info.warnings.push('This workspace is not a Git repository. Implementation comparison needs one.');
    return info;
  }
  info.isRepo = true;
  info.root = top.stdout.trim();
  info.branch = (await git(info.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const head = await git(info.root, ['rev-parse', 'HEAD']);
  if (head.ok) info.head = head.stdout.trim();
  else info.warnings.push('The repository has no commits yet. Make a first commit before creating worktrees.');
  info.dirtyFiles = (await git(info.root, ['status', '--porcelain'])).stdout.split('\n').filter(Boolean);
  if (info.dirtyFiles.length) info.warnings.push(`${info.dirtyFiles.length} uncommitted change(s) in the main workspace. Worktrees start from the chosen commit and will not contain them.`);
  if (await looksLikeD365(info.root)) {
    info.warnings.push(
      'This looks like a Dynamics 365 Finance and Operations (X++) project. Worktrees isolate source files only. The AOS database, shared package folders, build output and any deployed runtime are shared between agents: do not run database sync or deployment from agent worktrees at the same time.',
    );
  }
  return info;
}

async function looksLikeD365(root: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && /\.(rnrproj|axmodel)$/i.test(e.name)) return true;
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') {
        const sub = await fs.readdir(path.join(root, e.name)).catch(() => [] as string[]);
        if (sub.some((n) => /\.(rnrproj|axmodel)$/i.test(n) || n === 'AxClass' || n === 'AxTable')) return true;
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function branchName(sessionId: string, providerId: string): string {
  return `ai-compare/${assertSafeId(sessionId, 'session id')}/${assertSafeId(providerId, 'provider id')}`;
}

export async function createWorktrees(repoRoot: string, worktreeRoot: string, sessionId: string, providerIds: string[], baseCommit: string): Promise<Record<string, WorktreeRef>> {
  if (!/^[0-9a-f]{7,64}$/i.test(baseCommit)) throw new Error(`Base commit "${baseCommit}" is not a commit hash.`);
  const out: Record<string, WorktreeRef> = {};
  const created: WorktreeRef[] = [];
  try {
    for (const id of providerIds) {
      const dir = path.resolve(worktreeRoot, assertSafeId(sessionId, 'session id'), assertSafeId(id, 'provider id'));
      if (!isInside(worktreeRoot, dir)) throw new Error('Worktree path escapes the worktree root.');
      const branch = branchName(sessionId, id);
      await fs.mkdir(path.dirname(dir), { recursive: true });
      const r = await git(repoRoot, ['worktree', 'add', '-b', branch, dir, baseCommit], 120000);
      if (!r.ok) throw new Error(`git worktree add failed for ${id}: ${r.stderr.trim()}`);
      const ref = { branch, path: dir, baseCommit };
      created.push(ref);
      out[id] = ref;
    }
  } catch (e) {
    // Roll back what this call created, without force: a fresh worktree is clean.
    for (const c of created) {
      await git(repoRoot, ['worktree', 'remove', c.path]).catch(() => undefined);
      await git(repoRoot, ['branch', '-d', c.branch]).catch(() => undefined);
    }
    throw e;
  }
  return out;
}

export interface CollectOptions {
  verifyCommand?: string[];
  verifyTimeoutMs?: number;
  /** Where to write the full diff. */
  diffFile?: string;
}

/** Collect what an implementation agent changed. Stages files inside the throw-away worktree only; nothing is committed or pushed. */
export async function collectImplementation(wt: WorktreeRef, opts: CollectOptions = {}): Promise<ImplementationResult> {
  await git(wt.path, ['add', '-A']);
  const names = (await git(wt.path, ['diff', '--cached', '--name-only', wt.baseCommit])).stdout.split('\n').filter(Boolean);
  const stat = (await git(wt.path, ['diff', '--cached', '--stat', wt.baseCommit])).stdout.trim();
  const diff = (await git(wt.path, ['diff', '--cached', wt.baseCommit])).stdout;
  if (opts.diffFile) {
    await fs.mkdir(path.dirname(opts.diffFile), { recursive: true });
    await fs.writeFile(opts.diffFile, redactSecrets(diff).text, 'utf8');
  }
  const result: ImplementationResult = { changedFiles: names, diffStat: stat, diffFile: opts.diffFile };
  if (opts.verifyCommand?.length) {
    const t0 = Date.now();
    const [cmd, ...args] = opts.verifyCommand as [string, ...string[]];
    const exe = findExecutable(cmd);
    if (!exe) {
      result.verify = { command: opts.verifyCommand, exitCode: null, durationMs: 0, outputTail: `Command "${cmd}" was not found on PATH.` };
    } else {
      let out = '';
      const proc = startProcess({ launch: toLaunchSpec(exe), args, cwd: wt.path }, { onStdout: (c) => (out += c), onStderr: (c) => (out += c) });
      const timer = setTimeout(() => void proc.kill('timeout'), opts.verifyTimeoutMs ?? 600000);
      const r = await proc.done;
      clearTimeout(timer);
      result.verify = { command: opts.verifyCommand, exitCode: r.exitCode, durationMs: Date.now() - t0, outputTail: redactSecrets(out.slice(-3000)).text };
    }
  }
  return result;
}

export type RemoveOutcome = { removed: true; branchDeleted: boolean; note?: string } | { removed: false; reason: 'dirty' | 'error'; message: string; dirtyFiles?: string[] };

/** Remove a worktree. A dirty worktree is refused unless force is true; the caller must have asked the user. The branch is only removed with the safe "-d". */
export async function removeWorktree(repoRoot: string, wt: WorktreeRef, force = false): Promise<RemoveOutcome> {
  const status = await git(wt.path, ['status', '--porcelain']);
  const dirty = status.ok ? status.stdout.split('\n').filter(Boolean) : [];
  if (dirty.length && !force) return { removed: false, reason: 'dirty', message: `Worktree has ${dirty.length} uncommitted change(s).`, dirtyFiles: dirty };
  const args = ['worktree', 'remove', ...(force ? ['--force'] : []), wt.path];
  const r = await git(repoRoot, args);
  if (!r.ok) return { removed: false, reason: 'error', message: r.stderr.trim() };
  const b = await git(repoRoot, ['branch', '-d', wt.branch]);
  return { removed: true, branchDeleted: b.ok, note: b.ok ? undefined : `Branch ${wt.branch} was kept: ${b.stderr.trim()}` };
}
