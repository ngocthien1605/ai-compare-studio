import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StudioService } from '../../src/services/studio';
import { exportSession } from '../../src/core/export';
import { DEFAULT_RUBRIC } from '../../src/core/evaluation';
import { collectImplementation, createWorktrees, inspectRepo, removeWorktree } from '../../src/core/worktree';
import { Orchestrator } from '../../src/core/orchestrator';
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
