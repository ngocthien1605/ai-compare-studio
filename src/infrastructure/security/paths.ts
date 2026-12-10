import * as path from 'node:path';

/** True when `candidate` is `root` or located below it (after resolving `..` and symlink-free normalisation). */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Join path parts below `root` and throw when the result escapes it. */
export function safeJoin(root: string, ...parts: string[]): string {
  const full = path.resolve(root, ...parts);
  if (!isInside(root, full)) throw new Error(`Path escapes its root folder: ${parts.join('/')}`);
  return full;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/** Ids end up in file names and branch names, so only a small alphabet is allowed. */
export function assertSafeId(id: string, what = 'id'): string {
  if (!ID_RE.test(id) || id.includes('..')) throw new Error(`Invalid ${what}: "${id}"`);
  return id;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
