import { createHash, randomBytes } from 'node:crypto';

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function shortId(bytes = 4): string {
  return randomBytes(bytes).toString('hex');
}

/** Sortable, unique, safe for file and branch names: 20261210-141530-a1b2c3d4 */
export function newId(now = new Date()): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  const d = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
  return `${d}-${shortId()}`;
}
