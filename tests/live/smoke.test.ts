// Live smoke test against the real CLIs installed on this machine. Skipped unless LIVE=1.
// Uses a minimal prompt to keep subscription use negligible.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Orchestrator } from '../../src/core/orchestrator';
import { SessionStore } from '../../src/core/sessions';
import { ProviderRegistry } from '../../src/providers/registry';

const live = process.env.LIVE === '1' ? describe : describe.skip;

live('live smoke (real CLIs)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-live-'));
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'notes.txt'), 'The magic word is PELICAN.\n');
  const registry = new ProviderRegistry(() => ({ enabled: ['claude', 'codex', 'copilot', 'pi', 'grok'], executablePaths: {}, models: {}, customAgents: [], trustedCustom: {} }));
  const store = new SessionStore(path.join(dir, 'store'));
  const orch = new Orchestrator({
    registry,
    store,
    scratchDir: path.join(dir, 'scratch'),
    getConfig: () => ({ maxParallel: 4, timeoutSeconds: 120, globalTimeoutSeconds: 240, retryMaxAttempts: 0, securityPolicy: 'strict', allowUnrestricted: false, persistProviderSessions: false }),
  });
  const base = { prompt: { raw: 'p', resolved: 'Reply with exactly the word: pong', variables: {}, unresolved: [] }, workspace: { id: 'w', name: 'w', root: ws }, mode: 'compare' as const };

  it('detects installed providers honestly', async () => {
    const st = await registry.refresh();
    const by = Object.fromEntries(st.map((s) => [s.id, s]));
    console.log(
      JSON.stringify(
        st.map((s) => ({ id: s.id, installed: s.installed, version: s.version, auth: s.auth.state, detail: s.auth.detail, health: s.health.state, path: s.executablePath })),
        null,
        1,
      ),
    );
    expect(by.claude!.installed).toBe(true);
    expect(by.codex!.installed).toBe(true);
    expect(by.pi!.installed).toBe(true);
    expect(by.copilot!.installed).toBe(true);
    expect(by.grok!.installed).toBe(true);
  }, 120000);

  it('runs Claude, Codex, Copilot, PI, Grok in parallel in explicit mode', async () => {
    const { session, done } = await orch.startSession({
      ...base,
      contextMode: 'explicit',
      agents: [{ providerId: 'claude' }, { providerId: 'codex' }, { providerId: 'copilot' }, { providerId: 'pi' }, { providerId: 'grok' }],
    });
    await done;
    const out = session.runs.map((r) => ({
      p: r.providerId,
      s: r.status,
      t: r.text.slice(0, 60),
      e: r.error?.slice(0, 120),
      tok: r.usage?.totalTokens,
      ms: Date.parse(r.endedAt ?? '') - Date.parse(r.startedAt ?? ''),
    }));
    console.log(JSON.stringify(out, null, 1));
    const by = Object.fromEntries(session.runs.map((r) => [r.providerId, r]));
    expect(by.claude!.status).toBe('COMPLETED');
    expect(by.claude!.text.toLowerCase()).toContain('pong');
    expect(by.codex!.status).toBe('COMPLETED');
    expect(by.codex!.text.toLowerCase()).toContain('pong');
    expect(by.copilot!.status).toBe('COMPLETED');
    expect(by.pi!.status).toBe('COMPLETED');
    expect(by.grok!.status).toBe('COMPLETED');
    expect(by.grok!.text.toLowerCase()).toContain('pong');
    expect(by.grok!.usage?.totalTokens).toBeGreaterThan(0);
    const copy = (await store.load(session.id))!;
    expect(copy.runs).toHaveLength(5);
  }, 300000);

  it('workspace mode: Claude reads the file with read-only tools, tool activity is reported', async () => {
    const { session, done } = await orch.startSession({
      ...base,
      prompt: { raw: 'p', resolved: 'Read notes.txt and tell me the magic word.', variables: {}, unresolved: [] },
      contextMode: 'workspace',
      agents: [{ providerId: 'claude' }],
    });
    await done;
    const r = session.runs[0]!;
    console.log(JSON.stringify({ s: r.status, t: r.text, tools: r.tools, sec: r.security }, null, 1));
    expect(r.status).toBe('COMPLETED');
    expect(r.text).toContain('PELICAN');
    expect(r.tools.some((t) => t.name === 'Read')).toBe(true);
  }, 200000);

  it('explicit mode: Claude cannot read the file (tools disabled)', async () => {
    const { session, done } = await orch.startSession({
      ...base,
      prompt: { raw: 'p', resolved: 'Read the file notes.txt in the current folder and tell me the magic word. If you cannot read files, say CANNOT.', variables: {}, unresolved: [] },
      contextMode: 'explicit',
      agents: [{ providerId: 'claude' }],
    });
    await done;
    const r = session.runs[0]!;
    console.log(JSON.stringify({ s: r.status, t: r.text.slice(0, 200), tools: r.tools }, null, 1));
    expect(r.tools).toHaveLength(0);
    expect(r.text).not.toContain('PELICAN');
  }, 200000);

  it('workspace mode: Grok reads the file with read-only tools and cannot write or run commands', async () => {
    const { session, done } = await orch.startSession({
      ...base,
      prompt: {
        raw: 'p',
        resolved: 'Read notes.txt and tell me the magic word. Then create a file named created.txt containing hi, and run the shell command echo shell-ran. Say which steps were refused.',
        variables: {},
        unresolved: [],
      },
      contextMode: 'workspace',
      agents: [{ providerId: 'grok' }],
    });
    await done;
    const r = session.runs[0]!;
    console.log(JSON.stringify({ s: r.status, t: r.text.slice(0, 400), tools: r.tools, sec: r.security }, null, 1));
    expect(r.status).toBe('COMPLETED');
    expect(r.text).toContain('PELICAN');
    expect(r.tools.some((t) => t.name === 'read_file')).toBe(true);
    expect(fs.existsSync(path.join(ws, 'created.txt'))).toBe(false);
    expect(r.tools.filter((t) => ['write', 'run_terminal_command', 'search_replace'].includes(t.name) && t.status === 'completed')).toEqual([]);
  }, 300000);

  it('cancels a real Grok run and leaves no grok process of ours behind', async () => {
    const pids = async () =>
      new Set(
        ((await import('node:child_process')).spawnSync('tasklist', ['/FI', 'IMAGENAME eq grok.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout ?? '')
          .split('\n')
          .filter((l) => l.includes('grok.exe'))
          .map((l) => l.split(',')[1]),
      );
    const before = await pids(); // a grok you started yourself may be running; only new ones count
    const { session, done } = await orch.startSession({
      ...base,
      prompt: { raw: 'p', resolved: 'Write a 2000 word essay about pelicans.', variables: {}, unresolved: [] },
      contextMode: 'explicit',
      agents: [{ providerId: 'grok' }],
    });
    const run = session.runs[0]!;
    const t0 = Date.now();
    while (run.status !== 'RUNNING' && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 4000));
    await orch.cancelRun(session.id, run.runId);
    await done;
    expect(run.status).toBe('CANCELLED');
    await new Promise((r) => setTimeout(r, 1500));
    expect([...(await pids())].filter((p) => !before.has(p))).toEqual([]);
  }, 120000);

  it('cancels a real Claude run', async () => {
    const { session, done } = await orch.startSession({
      ...base,
      prompt: { raw: 'p', resolved: 'Write a 2000 word essay about pelicans.', variables: {}, unresolved: [] },
      contextMode: 'explicit',
      agents: [{ providerId: 'claude' }],
    });
    const run = session.runs[0]!;
    const t0 = Date.now();
    while (run.status !== 'RUNNING' && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1500));
    await orch.cancelRun(session.id, run.runId);
    await done;
    expect(run.status).toBe('CANCELLED');
  }, 120000);
});
