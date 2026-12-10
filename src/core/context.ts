import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GlobSet } from '../infrastructure/security/glob';
import { isSensitivePath } from '../infrastructure/security/sensitive';
import { redactSecrets } from '../infrastructure/security/redact';
import { toPosix, isInside } from '../infrastructure/security/paths';
import { git, isGitRepo } from '../infrastructure/git/git';
import { sha256 } from './hash';
import type { ContextItemRef, ContextManifest, ContextMode } from './types';

export interface ContextOptions {
  workspaceRoot: string;
  maxBytes: number;
  ignorePatterns: string[];
  redact: boolean;
  mode: ContextMode;
  /** Largest single file included. */
  maxFileBytes?: number;
  /** Absolute paths outside the workspace that the user picked in the native file dialog. Nothing else outside is read. */
  allowOutside?: string[];
}

export interface BuiltContext {
  text: string;
  manifest: ContextManifest;
}

const LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.md': 'markdown',
  '.cs': 'csharp',
  '.xpp': 'xpp',
  '.xml': 'xml',
  '.py': 'python',
  '.ps1': 'powershell',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.sql': 'sql',
  '.html': 'html',
  '.css': 'css',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
};

function escapeBlock(text: string): string {
  // Stop file content from closing our wrapper tags.
  return text.replace(/<\/(file|snippet|attached_context)>/gi, '<\\/$1>');
}

async function walk(dir: string, root: string, ignore: GlobSet, out: string[], excluded: ContextManifest['excluded']): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = toPosix(path.relative(root, full));
    if (e.isDirectory()) {
      if (e.name === '.git' || ignore.matches(rel) || ignore.matches(rel + '/')) {
        excluded.push({ path: rel + '/', reason: 'ignored folder' });
        continue;
      }
      await walk(full, root, ignore, out, excluded);
    } else if (e.isFile()) out.push(full);
  }
}

async function listFolder(folder: string, opts: ContextOptions, ignore: GlobSet, excluded: ContextManifest['excluded']): Promise<string[]> {
  if (await isGitRepo(opts.workspaceRoot)) {
    // Honour .gitignore: tracked files plus untracked files that are not ignored.
    const rel = toPosix(path.relative(opts.workspaceRoot, folder)) || '.';
    const r = await git(opts.workspaceRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', rel]);
    if (r.ok)
      return r.stdout
        .split('\0')
        .filter(Boolean)
        .map((p) => path.join(opts.workspaceRoot, p));
  }
  const out: string[] = [];
  await walk(folder, opts.workspaceRoot, ignore, out, excluded);
  return out;
}

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export async function buildContext(items: ContextItemRef[], opts: ContextOptions): Promise<BuiltContext> {
  const ignore = new GlobSet(opts.ignorePatterns);
  const excluded: ContextManifest['excluded'] = [];
  const warnings: string[] = [];
  const blocks: string[] = [];
  const included: ContextManifest['included'] = [];
  let bytes = 0;
  let truncated = false;
  const maxFile = opts.maxFileBytes ?? 1_000_000;
  const seen = new Set<string>();

  const add = (label: string, rel: string, content: string, language: string | undefined, tag: 'file' | 'snippet') => {
    let body = content;
    let redactions = 0;
    if (opts.redact) {
      const r = redactSecrets(body);
      body = r.text;
      redactions = r.count;
      if (r.count) warnings.push(`${r.count} secret-looking value(s) were replaced with [REDACTED] in ${label}.`);
    }
    const block = `<${tag} ${tag === 'file' ? 'path' : 'label'}="${rel.replace(/"/g, "'")}"${language ? ` language="${language}"` : ''}>\n${escapeBlock(body)}\n</${tag}>`;
    const size = Buffer.byteLength(block, 'utf8');
    if (bytes + size > opts.maxBytes) {
      truncated = true;
      excluded.push({ path: rel, reason: `context size limit (${opts.maxBytes} bytes) reached` });
      return;
    }
    bytes += size;
    blocks.push(block);
    included.push({ path: rel, label, bytes: size, hash: sha256(body), redactions });
  };

  const addFile = async (abs: string, explicit: boolean) => {
    const full = path.resolve(abs);
    if (seen.has(full)) return;
    seen.add(full);
    const inside = isInside(opts.workspaceRoot, full);
    const rel = inside ? toPosix(path.relative(opts.workspaceRoot, full)) : toPosix(full);
    const picked = !inside && (opts.allowOutside ?? []).some((p) => isInside(p, full));
    if (!inside && !picked) {
      excluded.push({ path: rel, reason: 'outside the workspace folder' });
      warnings.push(`${rel} is outside the workspace folder and was not attached.`);
      return;
    }
    if (picked) warnings.push(`${rel} is outside the workspace folder (you picked it).`);
    if (inside) {
      // A link (symlink or junction) inside the workspace must not lead somewhere else.
      const [realFile, realRoot] = await Promise.all([fs.realpath(full).catch(() => undefined), fs.realpath(opts.workspaceRoot).catch(() => undefined)]);
      if (realFile && realRoot && !isInside(realRoot, realFile)) {
        excluded.push({ path: rel, reason: 'link leads outside the workspace folder' });
        warnings.push(`${rel} is a link that leads outside the workspace and was not attached.`);
        return;
      }
    }
    if (isSensitivePath(rel)) {
      excluded.push({ path: rel, reason: 'sensitive file pattern' });
      if (explicit) warnings.push(`${rel} looks sensitive and was not attached.`);
      return;
    }
    if (!explicit && ignore.matches(rel)) {
      excluded.push({ path: rel, reason: 'ignore pattern' });
      return;
    }
    let buf: Buffer;
    try {
      const st = await fs.stat(full);
      if (st.size > maxFile) {
        excluded.push({ path: rel, reason: `larger than ${maxFile} bytes` });
        return;
      }
      buf = await fs.readFile(full);
    } catch (e) {
      excluded.push({ path: rel, reason: `unreadable: ${(e as Error).message}` });
      return;
    }
    if (looksBinary(buf)) {
      excluded.push({ path: rel, reason: 'binary file' });
      return;
    }
    add(rel, rel, buf.toString('utf8'), LANG[path.extname(rel).toLowerCase()], 'file');
  };

  for (const item of items) {
    if ((item.kind === 'file' || item.kind === 'folder') && item.path) {
      const abs = path.isAbsolute(item.path) ? item.path : path.join(opts.workspaceRoot, item.path);
      if (item.kind === 'file') await addFile(abs, true);
      else for (const f of await listFolder(abs, opts, ignore, excluded)) await addFile(f, false);
    } else if (item.text !== undefined) {
      add(item.label, item.label, item.text, item.language, 'snippet');
    }
  }

  const text = blocks.length ? `<attached_context>\n${blocks.join('\n')}\n</attached_context>` : '';
  if (truncated) warnings.push('Some content was left out because the context size limit was reached.');
  if (opts.mode === 'workspace') warnings.push('Workspace mode: agents can also read other workspace files with their own tools. Filtering above applies only to the attached context.');
  const serializedBytes = Buffer.byteLength(text, 'utf8');
  return {
    text,
    manifest: { mode: opts.mode, included, excluded, warnings, estimatedTokens: Math.ceil(serializedBytes / 4), serializedBytes, hash: sha256(text), truncated },
  };
}
