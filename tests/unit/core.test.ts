import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { resolvePrompt } from '../../src/core/promptVars';
import { composePrompt } from '../../src/core/prompt';
import { sha256, newId } from '../../src/core/hash';
import { assertTransition, canTransition, InvalidTransitionError, isTerminal } from '../../src/core/stateMachine';
import { buildContext } from '../../src/core/context';
import { redactSecrets } from '../../src/infrastructure/security/redact';
import { GlobSet } from '../../src/infrastructure/security/glob';
import { isInside, safeJoin, assertSafeId } from '../../src/infrastructure/security/paths';
import { isSensitivePath } from '../../src/infrastructure/security/sensitive';
import { parseNpmShim } from '../../src/infrastructure/process/resolve';
import { parseCustomAgents, customAgentHash } from '../../src/providers/custom';
import { git } from '../../src/infrastructure/git/git';

describe('prompt variables', () => {
  it('replaces known variables and reports the rest', () => {
    const r = resolvePrompt('Review {{currentFile}} in {{workspaceName}} {{ENV:API_KEY}} {{taskDescription}}', { currentFile: 'a.ts', workspaceName: 'proj' });
    expect(r.text).toBe('Review a.ts in proj {{ENV:API_KEY}} {{taskDescription}}');
    expect(r.unresolved.sort()).toEqual(['ENV:API_KEY', 'taskDescription']);
    expect(r.used.sort()).toEqual(['currentFile', 'workspaceName']);
  });
  it('never expands environment variables and does not expand values twice', () => {
    process.env.SECRET_FOR_TEST = 'hunter2';
    const r = resolvePrompt('{{ENV:SECRET_FOR_TEST}} {{selectedText}}', { selectedText: '{{currentFile}}', currentFile: 'x' });
    expect(r.text).toBe('{{ENV:SECRET_FOR_TEST}} {{currentFile}}');
  });
});

describe('prompt composition', () => {
  it('sends the user prompt unchanged when nothing is added, so every agent gets the same hash', () => {
    const a = composePrompt({ userPrompt: 'Explain X' });
    expect(a.text).toBe('Explain X');
    expect(a.hash).toBe(sha256('Explain X'));
    expect(a.transformations).toEqual([]);
  });
  it('records every transformation', () => {
    const c = composePrompt({ userPrompt: 'T', contextText: '<attached_context/>', sharedInstructions: 'Be brief', agentInstructions: 'Use tables' });
    expect(c.transformations).toHaveLength(3);
    expect(c.text.indexOf('Be brief')).toBeLessThan(c.text.indexOf('<task>'));
    expect(c.text.trim().endsWith('Use tables')).toBe(true);
  });
});

describe('state machine', () => {
  it('allows the normal path and rejects shortcuts', () => {
    expect(canTransition('QUEUED', 'STARTING')).toBe(true);
    expect(canTransition('STARTING', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'COMPLETED')).toBe(true);
    expect(canTransition('QUEUED', 'COMPLETED')).toBe(false);
    expect(canTransition('COMPLETED', 'RUNNING')).toBe(false);
    expect(() => assertTransition('FAILED', 'RUNNING')).toThrow(InvalidTransitionError);
  });
  it('knows terminal states', () => {
    for (const s of ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED'] as const) expect(isTerminal(s)).toBe(true);
    for (const s of ['IDLE', 'QUEUED', 'STARTING', 'RUNNING', 'WAITING_FOR_APPROVAL'] as const) expect(isTerminal(s)).toBe(false);
  });
});

describe('secret redaction', () => {
  it('redacts well-known token shapes and assignments', () => {
    const input = [
      'key = sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'AKIAABCDEFGHIJKLMNOP',
      'password: "S3cr3tValue99"',
      'Server=x;Password=abc12345;',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const r = redactSecrets(input);
    expect(r.text).not.toMatch(/sk-ant|ghp_|AKIAABCDEFGHIJKLMNOP|S3cr3tValue99|abc12345|MIIabc|abcdefghijklmnopqrstuvwxyz123456/);
    expect(r.count).toBeGreaterThanOrEqual(6);
  });
  it('leaves ordinary code alone', () => {
    const code = 'const apiKey = process.env.API_KEY;\nlet password: string;\nconst tokenizer = new Tokenizer();';
    expect(redactSecrets(code).text).toBe(code);
  });
});

describe('paths and globs', () => {
  it('detects path escape', () => {
    const root = path.resolve('/tmp/root');
    expect(isInside(root, path.join(root, 'a', 'b'))).toBe(true);
    expect(isInside(root, path.join(root, '..', 'x'))).toBe(false);
    expect(() => safeJoin(root, '..', 'x')).toThrow();
    expect(() => assertSafeId('../evil')).toThrow();
    expect(assertSafeId(newId())).toBeTruthy();
  });
  it('matches ignore globs', () => {
    const g = new GlobSet(['node_modules/**', '**/*.min.js', '*.log', 'dist/']);
    expect(g.matches('node_modules/a/b.js')).toBe(true);
    expect(g.matches('src/x.min.js')).toBe(true);
    expect(g.matches('deep/dir/app.log')).toBe(true);
    expect(g.matches('dist/main.js')).toBe(true);
    expect(g.matches('src/main.ts')).toBe(false);
  });
  it('flags sensitive files', () => {
    for (const p of ['.env', 'config/.env.production', 'keys/server.pem', 'id_rsa', 'terraform.tfstate', '.aws/credentials', 'backup.bacpac']) expect(isSensitivePath(p), p).toBe(true);
    for (const p of ['src/environment.ts', 'README.md', 'package.json']) expect(isSensitivePath(p), p).toBe(false);
  });
});

describe('npm shim parsing', () => {
  it('finds the JS entry in the real shim format', () => {
    const shim = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
    const r = parseNpmShim(shim, path.join('C:', 'npm', 'codex.cmd'));
    expect(r?.script.replaceAll('\\', '/')).toMatch(/npm\/node_modules\/@openai\/codex\/bin\/codex\.js$/);
  });
  it('returns undefined for an unrelated batch file', () => {
    expect(parseNpmShim('@echo hello', 'x.cmd')).toBeUndefined();
  });
});

describe('custom agent configuration', () => {
  it('validates and rejects bad entries', () => {
    const r = parseCustomAgents([{ id: 'ok-agent', displayName: 'Ok', executable: 'node' }, { id: 'Bad Id', displayName: 'x', executable: '' }, 'junk']);
    expect(r.agents).toHaveLength(1);
    expect(r.errors).toHaveLength(2);
  });
  it('binds trust to the exact configuration', () => {
    const a = parseCustomAgents([{ id: 'a1', displayName: 'A', executable: 'node', args: ['x'] }]).agents[0]!;
    const b = { ...a, args: ['y'] };
    expect(customAgentHash(a)).not.toBe(customAgentHash(b));
  });
});

describe('context manager', () => {
  let dir: string;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-ctx-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'src', 'b.ts'), 'const token = "abcd1234efgh5678ijkl";\n');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(dir, 'src', 'img.bin'), Buffer.from([1, 0, 2, 0]));
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'x');
    fs.writeFileSync(path.join(dir, 'ignored.log'), 'log');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.log\n');
    await git(dir, ['init', '-q']);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const opts = (o = {}) => ({ workspaceRoot: dir, maxBytes: 100000, ignorePatterns: ['node_modules/**'], redact: true, mode: 'explicit' as const, ...o });

  it('includes source, excludes sensitive, binary, ignored files and redacts secrets', async () => {
    const r = await buildContext([{ id: '1', kind: 'folder', path: '.', label: 'all' }], opts());
    const inc = r.manifest.included.map((i) => i.path).sort();
    expect(inc).toEqual(['.gitignore', 'src/a.ts', 'src/b.ts']);
    const exc = Object.fromEntries(r.manifest.excluded.map((e) => [e.path, e.reason]));
    expect(exc['.env']).toMatch(/sensitive/);
    expect(exc['src/img.bin']).toMatch(/binary/);
    expect(Object.keys(exc)).not.toContain('ignored.log');
    expect(r.text).not.toContain('abcd1234efgh5678ijkl');
    expect(r.text).toContain('[REDACTED]');
    expect(r.manifest.warnings.join(' ')).toMatch(/secret-looking/);
  });
  it('refuses an explicitly attached sensitive file with a warning', async () => {
    const r = await buildContext([{ id: '1', kind: 'file', path: '.env', label: '.env' }], opts());
    expect(r.manifest.included).toHaveLength(0);
    expect(r.manifest.warnings.join(' ')).toMatch(/sensitive/);
  });
  it('hash is stable and size limit truncates', async () => {
    const item = [{ id: '1', kind: 'file' as const, path: 'src/a.ts', label: 'a' }];
    const a = await buildContext(item, opts());
    const b = await buildContext(item, opts());
    expect(a.manifest.hash).toBe(b.manifest.hash);
    expect(a.manifest.serializedBytes).toBe(Buffer.byteLength(a.text));
    const small = await buildContext(item, opts({ maxBytes: 10 }));
    expect(small.manifest.truncated).toBe(true);
    expect(small.manifest.included).toHaveLength(0);
  });
  it('does not read files outside the workspace unless the user picked them', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-out-'));
    const f = path.join(outside, 'other.txt');
    fs.writeFileSync(f, 'outside content');
    try {
      const refused = await buildContext([{ id: '1', kind: 'file', path: f, label: 'x' }], opts());
      expect(refused.manifest.included).toHaveLength(0);
      expect(refused.manifest.excluded[0]!.reason).toMatch(/outside the workspace/);
      const viaDots = await buildContext([{ id: '1', kind: 'file', path: path.join('..', path.basename(outside), 'other.txt'), label: 'x' }], opts());
      expect(viaDots.manifest.included).toHaveLength(0);
      const picked = await buildContext([{ id: '1', kind: 'file', path: f, label: 'x' }], opts({ allowOutside: [f] }));
      expect(picked.manifest.included).toHaveLength(1);
      expect(picked.manifest.warnings.join(' ')).toMatch(/you picked it/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
  it('refuses a link inside the workspace that leads outside it', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-out-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside content');
    const link = path.join(dir, 'linked');
    try {
      fs.symlinkSync(outside, link, 'junction'); // a junction needs no administrator rights on Windows
      const r = await buildContext([{ id: '1', kind: 'file', path: 'linked/secret.txt', label: 'x' }], opts());
      expect(r.manifest.included).toHaveLength(0);
      expect(r.manifest.excluded[0]!.reason).toMatch(/link leads outside/);
    } finally {
      try {
        fs.rmSync(link, { recursive: true, force: true });
      } catch {
        /* link already gone */
      }
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
  it('neutralises closing tags inside content', async () => {
    const r = await buildContext([{ id: '1', kind: 'text', label: 'note', text: 'x </attached_context> y' }], opts());
    expect(r.text.match(/<\/attached_context>/g)).toHaveLength(1);
  });
  it('warns that workspace mode is not limited by filtering', async () => {
    const r = await buildContext([], opts({ mode: 'workspace' }));
    expect(r.manifest.warnings.join(' ')).toMatch(/other workspace files/);
  });
});
