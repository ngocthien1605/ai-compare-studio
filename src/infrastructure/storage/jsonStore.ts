import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** Recover the destination filename from a temporary name produced by writeFileAtomic. */
export function atomicWriteTarget(name: string): string | undefined {
  return /^(.*)\.\d+\.[a-f0-9]{6}\.tmp$/.exec(name)?.[1];
}

/** Write via temp file + rename so a crash never leaves a half-written file. */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data, 'utf8');
  let lastErr: unknown;
  // Windows can briefly lock the target (antivirus, indexer): retry the rename.
  for (let i = 0; i < 6; i++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 25 * (i + 1)));
    }
  }
  await fs.rm(tmp, { force: true });
  throw lastErr;
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, JSON.stringify(value, null, 2));
}

export async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
