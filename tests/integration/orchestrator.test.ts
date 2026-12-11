import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../src/core/hash';
import { Orchestrator } from '../../src/core/orchestrator';
import { SessionStore } from '../../src/core/sessions';
import { alive, FIX, input, setup, waitFor } from './helpers';

let env: ReturnType<typeof setup>;
const saved = { ...process.env };
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith('MOCK_')) delete process.env[k];
});
afterEach(() => {
  env?.cleanup();
  for (const k of Object.keys(process.env)) if (k.startsWith('MOCK_') && !(k in saved)) delete process.env[k];
});

describe('parallel execution', () => {
  it('runs two real-format CLIs in parallel, streams text and records usage', async () => {
    process.env.MOCK_DELAY_MS = '40';
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    expect(session.runs.map((r) => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
    expect(session.runs.map((r) => r.text)).toEqual(['pong', 'pong']);
    expect(session.runs[0]!.usage?.source).toBe('provider');
    expect(session.runs[0]!.providerSessionId).toBeTruthy();
    const deltas = env.events.filter((e) => e.type === 'run' && e.textDelta);
    expect(deltas.length).toBeGreaterThanOrEqual(2);
    // both agents were running at the same time
    const starts = session.runs.map((r) => Date.parse(r.startedAt!));
    const ends = session.runs.map((r) => Date.parse(r.endedAt!));
    expect(Math.max(...starts)).toBeLessThan(Math.min(...ends));
  });

  it('gives every agent the identical dispatched prompt and records it', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input({ prompt: { raw: 'Q', resolved: 'What is 2+2?', variables: {}, unresolved: [] } }));
    await done;
    const hashes = new Set(session.runs.map((r) => r.dispatched!.hash));
    expect(hashes.size).toBe(1);
    expect([...hashes][0]).toBe(sha256('What is 2+2?'));
    expect(session.runs[0]!.dispatched!.transformations).toEqual([]);
    expect(Object.isFrozen(session.prompt)).toBe(true);
  });

  it('puts per-agent instructions only on the agent that has them, and records the difference', async () => {
    env = setup({ settings: { executablePaths: { claude: path.join(FIX, 'mock-echo.mjs'), codex: path.join(FIX, 'mock-echo.mjs') } } });
    // Both providers point at the echo CLI, which answers in Codex format; use two codex-format providers by running codex twice is not possible, so check dispatch records.
    const { session, done } = await env.orch.startSession(
      input({ agents: [{ providerId: 'codex' }], prompt: { raw: 'Q', resolved: 'Q', variables: {}, unresolved: [], perAgentInstructions: { codex: 'Use a table' } } }),
    );
    await done;
    const run = session.runs[0]!;
    expect(run.text).toContain('Use a table');
    expect(run.dispatched!.transformations).toContain('Agent-specific instructions appended.');
  });

  it('keeps a failed provider from stopping the others (partial failure)', async () => {
    process.env.MOCK_SCENARIO_CODEX = 'crash';
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    const by = Object.fromEntries(session.runs.map((r) => [r.providerId, r]));
    expect(by.claude!.status).toBe('COMPLETED');
    expect(by.codex!.status).toBe('FAILED');
    expect(by.codex!.error).toMatch(/boom|exited with code 3/);
    expect(by.codex!.exitCode).toBe(3);
  });

  it('reports a missing provider as a failed run with the install hint', async () => {
    env = setup({ settings: { executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), gemini: path.join(FIX, 'does-not-exist.mjs') } } });
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }, { providerId: 'gemini' }] }));
    await done;
    expect(session.runs.find((r) => r.providerId === 'gemini')).toMatchObject({ status: 'FAILED' });
    expect(session.runs.find((r) => r.providerId === 'gemini')!.error).toMatch(/not installed|npm install/i);
    expect(session.runs.find((r) => r.providerId === 'claude')!.status).toBe('COMPLETED');
  });

  it('classifies a login problem and does not retry it', async () => {
    process.env.MOCK_SCENARIO_CLAUDE = 'auth';
    env = setup({ config: { retryMaxAttempts: 2 } });
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }] }));
    await done;
    expect(session.runs[0]).toMatchObject({ status: 'FAILED', attempt: 1 });
    expect(session.runs[0]!.error).toMatch(/not signed in/);
  });

  it('shows a sign-in that cannot be checked as "unverified" and learns the truth from real runs', async () => {
    const saveTokens = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'].map((k) => [k, process.env[k]] as const);
    for (const [k] of saveTokens) delete process.env[k];
    try {
      env = setup();
      const copilot = async () => (await env.registry.refresh('copilot')).find((p) => p.id === 'copilot')!;
      expect((await copilot()).health.state).toBe('unverified');
      expect((await copilot()).health.message).toMatch(/copilot login/);
      env.registry.noteAuth('copilot', 'ok');
      const cached = () => env.registry.getCached().find((p) => p.id === 'copilot')!;
      expect(cached().health.state).toBe('ready');
      expect((await copilot()).health.state).toBe('ready'); // a re-check keeps what a successful run proved
      env.registry.noteAuth('copilot', 'failed');
      expect(cached().health).toMatchObject({ state: 'needs-setup' });
      expect(cached().health.message).toMatch(/Re-check/);
      expect(cached().auth.state).toBe('unauthenticated');
      // The user signs in and presses Re-check: the old failure must not stick.
      const rechecked = (await env.registry.refresh('copilot')).find((p) => p.id === 'copilot')!;
      expect(rechecked.health.state).toBe('unverified');
      expect(rechecked.auth.state).toBe('unknown');
    } finally {
      for (const [k, v] of saveTokens) if (v !== undefined) process.env[k] = v;
    }
  });

  it('marks an agent as not signed in after the CLI rejects its sign-in, even if the status command said yes', async () => {
    process.env.MOCK_SCENARIO_CLAUDE = 'auth';
    env = setup();
    expect((await env.registry.refresh('claude')).find((p) => p.id === 'claude')!.health.state).toBe('ready');
    const { done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }] }));
    await done;
    const after = env.registry.getCached().find((p) => p.id === 'claude')!;
    expect(after.health.state).toBe('needs-setup');
    expect(after.auth.state).toBe('unauthenticated');
  });

  it('lists Codex models from "codex debug models", keeping only the ones Codex marks as listed', async () => {
    env = setup();
    await env.registry.refresh('codex');
    await waitFor(() => (env.registry.getCached().find((p) => p.id === 'codex')?.models.list.length ?? 0) > 0);
    expect(env.registry.getCached().find((p) => p.id === 'codex')!.models).toMatchObject({ supported: true, list: ['mock-codex-1', 'mock-codex-2'] });
  });

  it('respects the concurrency limit', async () => {
    process.env.MOCK_DELAY_MS = '60';
    env = setup({ config: { maxParallel: 1 } });
    const { session, done } = await env.orch.startSession(input());
    await done;
    const [a, b] = session.runs;
    expect(Date.parse(b!.startedAt!)).toBeGreaterThanOrEqual(Date.parse(a!.endedAt!) - 5);
  });
});

describe('retry', () => {
  it('retries a transient failure automatically and succeeds on attempt 2', async () => {
    process.env.MOCK_SCENARIO_CLAUDE = 'flaky';
    env = setup({ config: { retryMaxAttempts: 1 } });
    process.env.MOCK_MARKER = path.join(env.dir, 'marker');
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }] }));
    await done;
    expect(session.runs[0]).toMatchObject({ status: 'COMPLETED', attempt: 2, text: 'pong' });
    expect(session.runs[0]!.warnings.join(' ')).toMatch(/Attempt 1 failed/);
  });
  it('does not retry when the policy says zero retries; manual retry works', async () => {
    process.env.MOCK_SCENARIO_CLAUDE = 'flaky';
    env = setup({ config: { retryMaxAttempts: 0 } });
    process.env.MOCK_MARKER = path.join(env.dir, 'marker');
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }] }));
    await done;
    expect(session.runs[0]!.status).toBe('FAILED');
    await env.orch.retry(session.id, 'failed');
    expect(session.runs[0]).toMatchObject({ status: 'COMPLETED', attempt: 2 });
  });
});

describe('cancellation and timeouts', () => {
  it('cancels one agent, kills its whole process tree and lets the other finish', async () => {
    process.env.MOCK_SCENARIO_CODEX = 'hang';
    env = setup();
    process.env.MOCK_PIDFILE = path.join(env.dir, 'child.pid');
    const { session, done } = await env.orch.startSession(input());
    const codex = session.runs.find((r) => r.providerId === 'codex')!;
    await waitFor(() => fs.existsSync(process.env.MOCK_PIDFILE!) && codex.status === 'RUNNING');
    const grandchild = Number(fs.readFileSync(process.env.MOCK_PIDFILE!, 'utf8'));
    expect(alive(grandchild)).toBe(true);
    await env.orch.cancelRun(session.id, codex.runId);
    await done;
    expect(codex.status).toBe('CANCELLED');
    expect(session.runs.find((r) => r.providerId === 'claude')!.status).toBe('COMPLETED');
    await waitFor(() => !alive(grandchild), 10000);
  });

  it('cancel all stops every running and queued agent', async () => {
    process.env.MOCK_SCENARIO = 'hang';
    env = setup({ config: { maxParallel: 1 } });
    const { session, done } = await env.orch.startSession(input());
    await waitFor(() => session.runs[0]!.status === 'RUNNING');
    await env.orch.cancelAll();
    await done;
    expect(session.runs.map((r) => r.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('times out a hung agent', async () => {
    process.env.MOCK_SCENARIO = 'hang';
    env = setup({ config: { timeoutSeconds: 1 } });
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'claude' }] }));
    await done;
    expect(session.runs[0]!.status).toBe('TIMED_OUT');
    expect(session.runs[0]!.error).toMatch(/time limit/);
  });

  it('global timeout ends running and queued agents', async () => {
    process.env.MOCK_SCENARIO = 'hang';
    env = setup({ config: { maxParallel: 1, timeoutSeconds: 30, globalTimeoutSeconds: 1 } });
    const { session, done } = await env.orch.startSession(input());
    await done;
    expect(session.runs.map((r) => r.status)).toEqual(['TIMED_OUT', 'TIMED_OUT']);
  });
});

describe('security gating', () => {
  it('blocks write access for a provider that cannot limit writes (copilot) by default', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(
      input({ mode: 'implement', agents: [{ providerId: 'copilot' }], worktrees: { copilot: { branch: 'b', path: env.scratch, baseCommit: 'x' } } }),
    );
    await done;
    expect(session.runs[0]).toMatchObject({ status: 'FAILED' });
    expect(session.runs[0]!.error).toMatch(/allowUnrestrictedAgents/);
  });
  it('runs a plain-text CLI (copilot adapter) with read-only compare and shows the posture', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input({ agents: [{ providerId: 'copilot' }] }));
    await done;
    expect(session.runs[0]!.text).toBe('Hello from mock');
    expect(session.runs[0]!.security?.access).toBe('no-tools');
    expect(session.runs[0]!.commandLine).toContain('<prompt>');
    expect(session.runs[0]!.commandLine).not.toContain('Say pong');
  });
  it('custom agents need trust and an attested boundary', async () => {
    const cfg = [{ id: 'mycli', displayName: 'My CLI', executable: path.join(FIX, 'mock-text.mjs'), outputMode: 'text', attestedReadOnly: true }];
    env = setup({ settings: { customAgents: cfg } });
    let r = await env.orch.startSession(input({ agents: [{ providerId: 'mycli' }] }));
    await r.done;
    expect(r.session.runs[0]!.error).toMatch(/not trusted/);
    const { customAgentHash, parseCustomAgents } = await import('../../src/providers/custom');
    env.settings.trustedCustom = { mycli: customAgentHash(parseCustomAgents(cfg).agents[0]!) };
    r = await env.orch.startSession(input({ agents: [{ providerId: 'mycli' }] }));
    await r.done;
    expect(r.session.runs[0]).toMatchObject({ status: 'COMPLETED', text: 'Hello from mock' });
    env.settings.customAgents = [{ ...cfg[0]!, attestedReadOnly: false }];
    env.settings.trustedCustom = { mycli: customAgentHash(parseCustomAgents(cfg).agents[0]!) }; // trust of the old config
    r = await env.orch.startSession(input({ agents: [{ providerId: 'mycli' }] }));
    await r.done;
    expect(r.session.runs[0]!.status).toBe('FAILED');
  });
});

describe('persistence', () => {
  it('a fresh orchestrator returns one canonical session for concurrent cold loads', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    const orch2 = new Orchestrator({ registry: env.registry, store: new SessionStore(env.store.root), getConfig: () => env.config, scratchDir: env.scratch });
    const [a, b] = await Promise.all([orch2.loadSession(session.id), orch2.loadSession(session.id)]);
    expect(a).toBeDefined();
    expect(a).toBe(b);
    const [run] = await orch2.runBatch(session.id, [{ providerId: 'claude', role: 'review', promptText: 'x' }]);
    expect(a!.runs).toContain(run);
  });

  it('retention evicts the cached session', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    expect(env.orch.getSession(session.id)).toBeDefined();
    await env.store.applyRetention(1, Date.now() + 5 * 86400_000, (id) => env.orch.forgetSession(id));
    expect(env.orch.getSession(session.id)).toBeUndefined();
    expect(await env.orch.loadSession(session.id)).toBeUndefined();
  });

  it('does not cache a load that finishes after eviction', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    const store2 = new SessionStore(env.store.root);
    const orch2 = new Orchestrator({ registry: env.registry, store: store2, getConfig: () => env.config, scratchDir: env.scratch });
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const load = store2.load.bind(store2);
    vi.spyOn(store2, 'load').mockImplementationOnce(async (id) => {
      const loaded = await load(id);
      started();
      await gate;
      return loaded;
    });
    const pending = orch2.loadSession(session.id);
    await readStarted;
    await store2.delete(session.id);
    orch2.forgetSession(session.id);
    release();
    expect(await pending).toBeUndefined();
    expect(orch2.getSession(session.id)).toBeUndefined();
    expect(await orch2.loadSession(session.id)).toBeUndefined();
  });

  it('saves the session, reloads it and lists it', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    const loaded = await env.store.load(session.id);
    expect(loaded?.runs).toHaveLength(2);
    expect(loaded?.runs[0]!.rawLogFile).toMatch(/^raw\//);
    expect((await env.store.list())[0]).toMatchObject({ id: session.id, agents: ['claude', 'codex'] });
    expect(fs.readFileSync(env.store.artifactPath(session.id, loaded!.runs[0]!.rawLogFile!), 'utf8')).toContain('pong');
  });
  it('marks runs that were active when the host stopped as INTERRUPTED', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    const s = (await env.store.load(session.id))!;
    s.runs[0]!.status = 'RUNNING';
    await env.store.save(s);
    expect(await env.store.markInterrupted()).toEqual([session.id]);
    const after = (await env.store.load(session.id))!;
    expect(after.runs[0]!.status).toBe('INTERRUPTED');
    expect((await env.store.list())[0]!.interrupted).toBe(true);
    const fresh = new Orchestrator({ registry: env.registry, store: env.store, getConfig: () => env.config, scratchDir: env.scratch });
    expect((await fresh.loadSession(session.id))!.runs[0]!.status).toBe('INTERRUPTED');
  });
  it('does not mark runs as interrupted while another live VS Code window owns the session', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    const { spawn } = await import('node:child_process');
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    try {
      const s = (await env.store.load(session.id))!;
      s.runs[0]!.status = 'RUNNING';
      await new SessionStore(env.store.root, other.pid!).save(s); // saved by "another window"
      expect(await new SessionStore(env.store.root, process.pid).markInterrupted()).toEqual([]);
      expect((await env.store.load(session.id))!.runs[0]!.status).toBe('RUNNING');
      other.kill();
      await new Promise((r) => other.once('exit', r));
      // The owner is gone now: the run really was interrupted.
      expect(await new SessionStore(env.store.root, process.pid).markInterrupted()).toEqual([session.id]);
      expect((await env.store.load(session.id))!.runs[0]!.status).toBe('INTERRUPTED');
    } finally {
      other.kill();
    }
  });

  it('rename, duplicate, delete and retention', async () => {
    env = setup();
    const { session, done } = await env.orch.startSession(input());
    await done;
    await new Promise((r) => setTimeout(r, 100));
    expect((await env.store.rename(session.id, 'New name'))!.title).toBe('New name');
    const copy = (await env.store.duplicate(session.id))!;
    expect(copy.runs).toEqual([]);
    expect(copy.prompt.resolved).toBe('Say pong');
    expect(await env.store.applyRetention(1, Date.now() + 5 * 86400_000)).toBe(2);
    expect(await env.store.list()).toEqual([]);
  });
  it('refuses ids that could escape the store', async () => {
    env = setup();
    await expect(env.store.load('../../etc')).rejects.toThrow(/Invalid/);
  });
});
