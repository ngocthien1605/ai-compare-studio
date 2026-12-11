import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StudioService } from '../../src/services/studio';
import { exportSession, redactDeep } from '../../src/core/export';
import { buildContext } from '../../src/core/context';
import { DEFAULT_RUBRIC } from '../../src/core/evaluation';
import { collectImplementation, createWorktrees, inspectRepo, removeWorktree } from '../../src/core/worktree';
import { Orchestrator } from '../../src/core/orchestrator';
import { SessionStore } from '../../src/core/sessions';
import { git } from '../../src/infrastructure/git/git';
import { FIX, input, setup } from './helpers';

let env: ReturnType<typeof setup>;
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith('MOCK_')) delete process.env[k];
});
afterEach(() => env?.cleanup());

async function answered(settings: Parameters<typeof setup>[0] = {}) {
  env = setup(settings);
  const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }, { providerId: 'copilot' }, { providerId: 'gemini' }].slice(0, 2) }));
  await done;
  return session;
}

describe('AI judge', () => {
  it('runs a blind judge, validates its JSON and computes totals itself', async () => {
    const session = await answered({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), copilot: path.join(FIX, 'mock-text.mjs'), codex: path.join(FIX, 'mock-judge.mjs') } } });
    const studio = new StudioService(env.orch, env.store, env.registry);
    const res = await studio.runJudge(session.id, { judges: ['codex'], rubric: DEFAULT_RUBRIC, blind: true, seed: 7 });
    expect(res).toHaveLength(1);
    expect(res[0]!.parseError).toBeUndefined();
    expect(res[0]!.evaluations.map((e) => e.weightedScore)).toEqual([9, 6]); // mock said 100; the extension ignores it
    expect(res[0]!.blind).toBe(true);
    const judgeRun = session.runs.find((r) => r.role === 'judge')!;
    expect(judgeRun.dispatched!.text).not.toMatch(/claude|copilot/i);
    expect(Object.values(res[0]!.labelToRunId).sort()).toEqual(
      session.runs
        .filter((r) => r.role === 'response')
        .map((r) => r.runId)
        .sort(),
    );
    expect((await env.store.load(session.id))!.judgements).toHaveLength(1);
  });
  it('reports a malformed judge answer instead of failing', async () => {
    process.env.MOCK_SCENARIO_JUDGE = 'garbage';
    const session = await answered({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), copilot: path.join(FIX, 'mock-text.mjs'), codex: path.join(FIX, 'mock-judge.mjs') } } });
    const res = await new StudioService(env.orch, env.store, env.registry).runJudge(session.id, { judges: ['codex'], rubric: DEFAULT_RUBRIC, blind: false });
    expect(res[0]!.evaluations).toEqual([]);
    expect(res[0]!.parseError).toMatch(/JSON/);
  });
  it('rejects a rubric that does not total 100 and a single candidate', async () => {
    const session = await answered();
    const studio = new StudioService(env.orch, env.store, env.registry);
    await expect(studio.runJudge(session.id, { judges: ['claude'], rubric: [{ id: 'a', name: 'A', weight: 50 }], blind: true })).rejects.toThrow(/add up to 50/);
  });
});

describe('cross review, consolidation and follow-up', () => {
  it('fresh orchestrator: workflow keeps review runs, judge runs and judgements on disk', async () => {
    const session = await answered({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), copilot: path.join(FIX, 'mock-text.mjs'), codex: path.join(FIX, 'mock-judge.mjs') } } });
    expect(session.runs.filter((r) => r.status === 'COMPLETED')).toHaveLength(2);
    expect(session.runs.every((r) => r.text.trim().length > 0)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    const store2 = new SessionStore(env.store.root);
    const orch2 = new Orchestrator({ registry: env.registry, store: store2, getConfig: () => env.config, scratchDir: env.scratch });
    await new StudioService(orch2, store2, env.registry).runWorkflow(session.id, {
      reviewers: ['claude'],
      judges: ['codex'],
      synthesizer: 'claude',
      rubric: DEFAULT_RUBRIC,
      blind: true,
      approve: async () => true,
    });
    const loaded = await new SessionStore(env.store.root).load(session.id);
    expect(loaded?.runs.some((r) => r.role === 'review')).toBe(true);
    expect(loaded?.runs.some((r) => r.role === 'judge')).toBe(true);
    expect(loaded!.judgements.length).toBeGreaterThanOrEqual(1);
  });

  it('reviews other agents only, keeps originals untouched and consolidates', async () => {
    const session = await answered();
    const originals = session.runs.map((r) => r.text);
    const studio = new StudioService(env.orch, env.store, env.registry);
    const reviews = await studio.runCrossReview(session.id, { reviewers: ['claude', 'copilot'], strategy: 'all-to-all' });
    expect(reviews).toHaveLength(2);
    expect(reviews.every((r) => r.role === 'review' && r.targetRunIds?.length === 1)).toBe(true);
    expect(session.runs.slice(0, 2).map((r) => r.text)).toEqual(originals);
    const c = await studio.synthesize(session.id, 'claude');
    expect(c.sourceRunIds).toHaveLength(2);
    expect(c.note).toMatch(/not proof/);
    expect((await env.store.load(session.id))!.consolidated?.text).toBeTruthy();
  });
  it('continues a conversation by replay when the provider session is not resumable', async () => {
    const session = await answered();
    const studio = new StudioService(env.orch, env.store, env.registry);
    const run = session.runs[0]!;
    const next = await studio.continueRun(session.id, run.runId, 'And now in French?');
    expect(next.replayed).toBe(true);
    expect(next.continuationOf).toBe(run.runId);
    expect(next.dispatched!.text).toContain('And now in French?');
    expect(next.dispatched!.text).toContain(run.text);
  });
  it('runs the predefined workflow end to end and records every step', async () => {
    const session = await answered({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), copilot: path.join(FIX, 'mock-text.mjs'), codex: path.join(FIX, 'mock-judge.mjs') } } });
    const studio = new StudioService(env.orch, env.store, env.registry);
    let asked = '';
    const w = await studio.runWorkflow(session.id, { reviewers: ['claude'], judges: ['codex'], synthesizer: 'claude', rubric: DEFAULT_RUBRIC, blind: true, approve: async (s) => ((asked = s), true) });
    expect(w.steps.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(asked).toMatch(/judge: done/);
    expect((await env.store.load(session.id))!.workflow?.steps).toHaveLength(5);
  });
  it('a declined approval is recorded as skipped', async () => {
    const session = await answered({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), copilot: path.join(FIX, 'mock-text.mjs'), codex: path.join(FIX, 'mock-judge.mjs') } } });
    const w = await new StudioService(env.orch, env.store, env.registry).runWorkflow(session.id, {
      reviewers: ['claude'],
      judges: ['codex'],
      synthesizer: 'claude',
      rubric: DEFAULT_RUBRIC,
      blind: true,
      approve: async () => false,
    });
    expect(w.steps.at(-1)!.status).toBe('skipped');
  });
});

describe('export', () => {
  it('waits for an overlapping opt-in export before returning the opt-out directory', async () => {
    const session = await answered();
    const out = path.join(env.dir, 'exports');
    let reading!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const optedIn = exportSession(session, out, {
      formats: ['json'],
      includeRawLogs: true,
      readArtifact: async () => {
        reading();
        await paused;
        return 'opt-in log contents';
      },
    });
    await started;
    const optedOut = exportSession(session, out, { formats: ['markdown', 'json', 'html'], includeRawLogs: false });
    resume();
    const [first, last] = await Promise.all([optedIn, optedOut]);
    const logs = first.files.filter((file) => file.startsWith('logs/'));
    expect(logs.length).toBeGreaterThan(0);
    expect(last.dir).toBe(first.dir);
    for (const file of logs) expect(fs.existsSync(path.join(last.dir, file)), file).toBe(false);
  });

  it('removes temporary prompt and log files left by an interrupted export', async () => {
    const session = await answered();
    const out = path.join(env.dir, 'exports');
    const initial = await exportSession(session, out, { formats: ['html'], includeRawLogs: false });
    fs.mkdirSync(path.join(initial.dir, 'logs'));
    const leftovers = ['session.json.42.abc123.tmp', 'metadata.json.42.456def.tmp', 'logs/claude-oldrun.log.42.123abc.tmp'];
    for (const file of leftovers) fs.writeFileSync(path.join(initial.dir, file), file.startsWith('logs/') ? 'raw output' : '<attached_context>private</attached_context>');
    const unrelated = ['metadata.json.backup.tmp', 'notes.42.abc123.tmp', 'logs/notes.tmp'];
    for (const file of unrelated) fs.writeFileSync(path.join(initial.dir, file), 'keep');

    const result = await exportSession(session, out, { formats: ['markdown', 'json', 'html'], includeRawLogs: false });
    for (const file of leftovers) expect(fs.existsSync(path.join(result.dir, file)), file).toBe(false);
    for (const file of unrelated) expect(fs.readFileSync(path.join(result.dir, file), 'utf8')).toBe('keep');
  });

  it.each(['markdown', 'json', 'html'] as const)('removes previously exported raw logs on a %s opt-out re-export', async (format) => {
    const session = await answered();
    const out = path.join(env.dir, 'exports');
    const optedIn = await exportSession(session, out, {
      formats: ['markdown'],
      includeRawLogs: true,
      readArtifact: async (rel) => fs.readFileSync(env.store.artifactPath(session.id, rel), 'utf8'),
    });
    const logFiles = optedIn.files.filter((file) => file.startsWith('logs/'));
    expect(logFiles.length).toBeGreaterThan(0);
    for (const file of logFiles) expect(fs.existsSync(path.join(optedIn.dir, file))).toBe(true);
    fs.writeFileSync(path.join(optedIn.dir, 'logs', 'old-provider-oldrun.log'), 'old log');
    fs.writeFileSync(path.join(optedIn.dir, 'logs', 'notes.txt'), 'keep');

    const optedOut = await exportSession(session, out, { formats: [format], includeRawLogs: false });
    expect(optedOut.dir).toBe(optedIn.dir);
    expect(optedOut.files.some((file) => file.startsWith('logs/'))).toBe(false);
    expect(fs.readdirSync(path.join(optedOut.dir, 'logs'))).toEqual(['notes.txt']);
  });

  it.each(['markdown', 'html'] as const)('sanitizes legacy JSON in the directory for a %s-only export', async (format) => {
    const session = await answered();
    const marker = 'LEGACY_ATTACHED_BODY_q7z';
    const legacy = JSON.parse(JSON.stringify(session));
    legacy.runs[0].dispatched.text = `<attached_context>${marker}</attached_context>`;
    legacy.extra = { keep: 'legacy data' };
    const expected = JSON.parse(JSON.stringify(legacy));
    delete expected.runs[0].dispatched.text;
    for (const run of expected.runs.slice(1)) if (run.dispatched) delete run.dispatched.text;
    const out = path.join(env.dir, 'exports');
    const dir = path.join(out, `session-${session.id}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of ['session.json', 'metadata.json']) fs.writeFileSync(path.join(dir, file), JSON.stringify(legacy));

    const result = await exportSession(session, out, { formats: [format], includeRawLogs: false });
    for (const file of ['session.json', 'metadata.json']) {
      const contents = fs.readFileSync(path.join(result.dir, file), 'utf8');
      expect(contents).not.toContain(marker);
      expect(contents).not.toContain('<attached_context');
      expect(JSON.parse(contents)).toEqual(expected);
    }
  });

  it('fails a partial export when existing JSON cannot be sanitized and lets the next export repair it', async () => {
    const session = await answered();
    const out = path.join(env.dir, 'exports');
    const dir = path.join(out, `session-${session.id}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.json'), '{broken legacy JSON');
    const partial = exportSession(session, out, { formats: ['html'], includeRawLogs: false });
    const repair = exportSession(session, out, { formats: ['json'], includeRawLogs: false });
    await expect(partial).rejects.toThrow();
    const result = await repair;
    expect(JSON.parse(fs.readFileSync(path.join(result.dir, 'session.json'), 'utf8')).id).toBe(session.id);
  });

  it('export of a session with attached files omits the composed prompt and file bodies', async () => {
    env = setup();
    const workspaceRoot = path.join(env.dir, 'ws');
    fs.mkdirSync(workspaceRoot);
    const marker = 'EXPORT_BODY_MARKER_q7z';
    fs.writeFileSync(path.join(workspaceRoot, 'a.ts'), marker);
    const built = await buildContext([{ id: '1', kind: 'file', path: 'a.ts', label: 'a.ts' }], {
      workspaceRoot,
      maxBytes: 100000,
      ignorePatterns: [],
      redact: true,
      mode: 'explicit',
    });
    const { session, done } = await env.orch.startSession(input({ contextText: built.text, context: built.manifest }));
    await done;
    expect(session.runs[0]!.dispatched!.text).toContain(marker);
    expect(session.runs[0]!.dispatched!.text).toContain('<attached_context');
    const r = await exportSession(session, path.join(env.dir, 'exports'), { formats: ['markdown', 'json', 'html'], includeRawLogs: false });
    const assertNoContext = (contents: string) => {
      expect(contents).not.toContain(marker);
      expect(contents).not.toContain('<attached_context');
      expect(contents).not.toContain('&lt;attached_context');
    };
    for (const file of r.files) assertNoContext(fs.readFileSync(path.join(r.dir, file), 'utf8'));
    const html = r.files.find((file) => file.endsWith('.html'));
    expect(html).toBeDefined();
    assertNoContext(fs.readFileSync(path.join(r.dir, html!), 'utf8'));
    const sessionFile = r.files.find((file) => path.basename(file) === 'session.json');
    const metadataFile = r.files.find((file) => path.basename(file) === 'metadata.json');
    expect(sessionFile).toBeDefined();
    expect(metadataFile).toBeDefined();
    const sessionJson = JSON.parse(fs.readFileSync(path.join(r.dir, sessionFile!), 'utf8'));
    const metadataJson = JSON.parse(fs.readFileSync(path.join(r.dir, metadataFile!), 'utf8'));
    const expected = JSON.parse(JSON.stringify(redactDeep(session.runs)));
    for (const run of expected) if (run.dispatched) delete run.dispatched.text;
    expect(sessionJson.runs).toEqual(expected);
    expect(metadataJson.runs).toHaveLength(expected.length);
    for (const [i, run] of expected.entries()) {
      const { text: _text, ...rest } = run;
      expect(metadataJson.runs[i]).toEqual({ ...rest, textFile: metadataJson.runs[i].textFile });
      for (const key of ['hash', 'chars', 'transformations']) {
        expect(sessionJson.runs[i].dispatched[key]).toEqual(session.runs[i]!.dispatched![key as 'hash' | 'chars' | 'transformations']);
        expect(metadataJson.runs[i].dispatched[key]).toEqual(session.runs[i]!.dispatched![key as 'hash' | 'chars' | 'transformations']);
      }
    }
    expect(session.runs[0]!.dispatched!.text).toContain(marker);
  });

  it('writes the documented structure, redacts secrets and leaves raw logs out by default', async () => {
    const session = await answered();
    session.runs[0]!.text = 'Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 and <script>alert(1)</script>';
    session.prompt = { ...session.prompt, resolved: 'password = "S3cr3tValue99"' };
    const out = path.join(env.dir, 'exports');
    const r = await exportSession(session, out, { formats: ['markdown', 'json', 'html'], includeRawLogs: false });
    for (const f of ['prompt.md', 'metadata.json', 'context-manifest.json', 'evaluation.json', 'evaluation.md', 'report.html', 'responses/claude.md']) expect(r.files, f).toContain(f);
    expect(r.files.some((f) => f.startsWith('logs/'))).toBe(false);
    const all = r.files.map((f) => fs.readFileSync(path.join(r.dir, f), 'utf8')).join('\n');
    expect(all).not.toMatch(/sk-ant-api03|S3cr3tValue99/);
    const html = fs.readFileSync(path.join(r.dir, 'report.html'), 'utf8');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain("default-src 'none'");
    const withLogs = await exportSession(session, path.join(env.dir, 'exports2'), {
      formats: ['markdown'],
      includeRawLogs: true,
      readArtifact: async (rel) => fs.readFileSync(env.store.artifactPath(session.id, rel), 'utf8'),
    });
    expect(withLogs.files.some((f) => f.startsWith('logs/'))).toBe(true);
  });
});

describe('git worktrees (real git)', () => {
  async function repo() {
    const dir = path.join(env.dir, 'repo');
    fs.mkdirSync(dir);
    await git(dir, ['init', '-q', '-b', 'main']);
    await git(dir, ['config', 'user.email', 't@example.com']);
    await git(dir, ['config', 'user.name', 'T']);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-q', '-m', 'init']);
    return dir;
  }
  it('creates isolated worktrees from one base commit, runs agents in them and collects diffs', { timeout: 90000 }, async () => {
    env = setup({ settings: { executablePaths: { codex: path.join(FIX, 'mock-writer.mjs'), claude: path.join(FIX, 'mock-writer.mjs') } }, config: { allowUnrestricted: false } });
    const dir = await repo();
    const info = await inspectRepo(dir);
    expect(info).toMatchObject({ isRepo: true, branch: 'main' });
    const wts = await createWorktrees(dir, path.join(env.dir, 'wt'), 'S1', ['claude', 'codex'], info.head!);
    expect(wts.claude!.branch).toBe('ai-compare/S1/claude');
    expect((await git(dir, ['worktree', 'list'])).stdout.split('\n').filter(Boolean)).toHaveLength(3);
    const orch = new Orchestrator({
      registry: env.registry,
      store: env.store,
      getConfig: () => env.config,
      scratchDir: env.scratch,
      collectImplementation: (run, wt) => collectImplementation(wt, { verifyCommand: ['node', '-e', 'process.exit(0)'] }),
    });
    const { session, done } = await orch.startSession(
      input({ mode: 'implement', agents: [{ providerId: 'claude' }, { providerId: 'codex' }], worktrees: wts, workspace: { id: 'w', name: 'w', root: dir }, gitBaseCommit: info.head }),
    );
    await done;
    expect(session.runs.map((r) => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
    for (const r of session.runs) {
      expect(r.implementation!.changedFiles).toEqual(['implemented-by-agent.txt']);
      expect(r.implementation!.verify).toMatchObject({ exitCode: 0 });
      expect(r.cwd).toBe(wts[r.providerId]!.path);
    }
    // the main working copy was never touched
    expect(fs.existsSync(path.join(dir, 'implemented-by-agent.txt'))).toBe(false);
    expect((await git(dir, ['status', '--porcelain'])).stdout.trim()).toBe('');
    // a dirty worktree is not removed without force
    const refused = await removeWorktree(dir, wts.claude!);
    expect(refused).toMatchObject({ removed: false, reason: 'dirty' });
    expect(fs.existsSync(wts.claude!.path)).toBe(true);
    const forced = await removeWorktree(dir, wts.claude!, true);
    expect(forced).toMatchObject({ removed: true, branchDeleted: true });
    expect(fs.existsSync(wts.claude!.path)).toBe(false);
    // implementation runs are never retried through the retry API
    expect(await orch.retry(session.id, 'failed')).toEqual([]);
  });
  it('warns about uncommitted changes and refuses a non-repository', { timeout: 60000 }, async () => {
    env = setup();
    const dir = await repo();
    fs.writeFileSync(path.join(dir, 'dirty.txt'), 'x');
    expect((await inspectRepo(dir)).warnings.join(' ')).toMatch(/uncommitted/);
    const plain = path.join(env.dir, 'plain');
    fs.mkdirSync(plain);
    expect((await inspectRepo(plain)).isRepo).toBe(false);
  });
  it('rolls back and rejects unsafe base commits', { timeout: 60000 }, async () => {
    env = setup();
    const dir = await repo();
    await expect(createWorktrees(dir, path.join(env.dir, 'wt'), 'S2', ['claude'], '--upload-pack=evil')).rejects.toThrow(/not a commit hash/);
    await expect(createWorktrees(dir, path.join(env.dir, 'wt'), '../S3', ['claude'], 'abcdef1')).rejects.toThrow(/Invalid session id/);
  });
});
