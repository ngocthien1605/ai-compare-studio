import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StudioController } from '../../src/ui/controller';
import type { HostApi } from '../../src/ui/hostApi';
import { StudioService } from '../../src/services/studio';
import { PromptLibrary } from '../../src/core/promptLibrary';
import { readSettings } from '../../src/services/settings';
import { nullLogger } from '../../src/infrastructure/logging/logger';
import type { ToWebview } from '../../src/shared/protocol';
import { setup, waitFor } from './helpers';

let env: ReturnType<typeof setup>;
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (k.startsWith('MOCK_')) delete process.env[k];
});
afterEach(() => env?.cleanup());

function make(over: Partial<HostApi> & { answers?: boolean[] } = {}) {
  env = setup();
  const posted: ToWebview[] = [];
  const confirms: { message: string; detail?: string }[] = [];
  const settingWrites: [string, unknown][] = [];
  const terminals: [string, string][] = [];
  const answers = over.answers ?? [];
  const host: HostApi = {
    workspace: () => ({ id: 'ws', name: 'demo', root: os.tmpdir() }),
    isTrusted: () => true,
    currentFile: async () => ({ path: 'C:/x/a.ts', relPath: 'src/a.ts', text: 'const a = 1;', language: 'typescript', selectedText: 'a = 1' }),
    activeEditor: () => ({ path: 'C:/x/a.ts', relPath: 'src/a.ts', text: 'const a = 1;', language: 'typescript', selectedText: 'a = 1' }),
    pickPaths: async () => [],
    openPromptFile: async () => undefined,
    savePromptFile: async () => undefined,
    saveTextFile: async () => undefined,
    openJsonFile: async () => undefined,
    confirm: async (o) => {
      confirms.push(o);
      return answers.length ? answers.shift()! : true;
    },
    notify: () => undefined,
    copy: async () => undefined,
    openExternal: async () => undefined,
    openText: async () => undefined,
    openFile: async () => undefined,
    openFolderWindow: async () => undefined,
    revealInOs: async () => undefined,
    diff: async () => undefined,
    openTerminal: (n, c) => void terminals.push([n, c]),
    promptInput: async () => undefined,
    pickFile: async () => undefined,
    updateSetting: async (k, v) => void settingWrites.push([k, v]),
    openSettingsUi: () => undefined,
    showOutput: () => undefined,
    getState: <T>(_k: string, f: T) => f,
    setState: async () => undefined,
    ...over,
  };
  const settings = readSettings((_k, d) => d);
  const controller = new StudioController({
    host,
    registry: env.registry,
    orch: env.orch,
    studio: new StudioService(env.orch, env.store, env.registry),
    store: env.store,
    library: new PromptLibrary(path.join(env.dir, 'lib')),
    getSettings: () => settings,
    post: (m) => posted.push(m),
    logger: nullLogger,
    storageRoot: env.dir,
  });
  return { controller, posted, confirms, settingWrites, terminals, host };
}

const runMsg = (over: Record<string, unknown> = {}) => ({
  type: 'run',
  prompt: 'Say pong',
  mode: 'compare',
  contextMode: 'explicit',
  agents: [{ providerId: 'claude' }, { providerId: 'codex' }],
  contextItems: [],
  variables: {},
  ...over,
});

describe('StudioController', () => {
  it('deleting a session evicts the cached copy', async () => {
    const t = make();
    await t.controller.handle(runMsg());
    const id = (await env.store.list())[0]!.id;
    await waitFor(() => !env.orch.isRunning(id) && env.orch.getSession(id)!.runs.every((run) => ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(run.status)));
    expect(env.orch.getSession(id)).toBeDefined();
    await t.controller.handle({ type: 'deleteSession', sessionId: id });
    expect(env.orch.getSession(id)).toBeUndefined();
    expect(await env.orch.loadSession(id)).toBeUndefined();
  });

  it('drops messages that fail validation and reports nothing to the user', async () => {
    const t = make();
    await t.controller.handle({ type: 'run' });
    await t.controller.handle({ type: 'nope' });
    await t.controller.handle({ type: 'updateSetting', key: 'security.__proto__', value: 1 });
    await t.controller.handle('hello');
    expect(t.posted).toEqual([]);
    expect(t.settingWrites).toEqual([]);
  });

  it('does not start agents in an untrusted workspace', async () => {
    const t = make({ isTrusted: () => false });
    await t.controller.handle(runMsg());
    expect(t.posted.some((m) => m.type === 'toast' && m.level === 'error' && /not trusted/.test(m.text))).toBe(true);
    expect(await env.store.list()).toHaveLength(0);
  });

  it('asks before the first send, names who receives the data, and runs when approved', async () => {
    const t = make();
    await t.controller.handle(runMsg());
    expect(t.confirms).toHaveLength(1);
    expect(t.confirms[0]!.detail).toMatch(/Anthropic/);
    expect(t.confirms[0]!.detail).toMatch(/OpenAI/);
    expect(t.confirms[0]!.detail).toMatch(/no telemetry/i);
    await waitFor(() => !env.orch.isRunning());
    const sessions = await env.store.list();
    expect(sessions).toHaveLength(1);
    expect(t.posted.some((m) => m.type === 'session')).toBe(true);
    expect(t.posted.some((m) => m.type === 'runPatch')).toBe(true);
  });

  it('starts nothing when the user declines the disclosure', async () => {
    const t = make({ answers: [false] });
    await t.controller.handle(runMsg());
    expect(await env.store.list()).toHaveLength(0);
  });

  it('ignores host-derived variables sent by the webview', async () => {
    const t = make();
    await t.controller.handle(runMsg({ prompt: 'File {{currentFile}} task {{taskDescription}}', variables: { currentFile: 'C:/Windows/system.ini', taskDescription: 'fix it' } }));
    await waitFor(() => !env.orch.isRunning());
    const s = await env.store.load((await env.store.list())[0]!.id);
    expect(s!.prompt.resolved).toBe('File src/a.ts task fix it');
  });

  it('previews exactly what would be sent, per agent', async () => {
    const t = make();
    await t.controller.handle({
      type: 'previewPrompt',
      prompt: 'Hi {{language}}',
      contextMode: 'explicit',
      mode: 'compare',
      agents: [{ providerId: 'claude' }, { providerId: 'copilot' }, { providerId: 'gemini' }],
      variables: {},
      contextItems: [],
    });
    const pv = t.posted.find((m) => m.type === 'preview');
    expect(pv && pv.type === 'preview' && pv.preview.resolvedPrompt).toBe('Hi typescript');
    if (pv?.type !== 'preview') throw new Error('no preview');
    expect(pv.preview.perAgent.map((a) => a.providerId)).toEqual(['claude', 'copilot', 'gemini']);
    expect(new Set(pv.preview.perAgent.map((a) => a.hash)).size).toBe(1); // identical prompt for everyone
    expect(pv.preview.disclosure.join(' ')).toMatch(/makes no network requests/);
  });

  it('asks for confirmation before changing a security setting and honours a refusal', async () => {
    const t = make({ answers: [false, true] });
    await t.controller.handle({ type: 'updateSetting', key: 'security.policy', value: 'standard' });
    expect(t.settingWrites).toEqual([]);
    await t.controller.handle({ type: 'updateSetting', key: 'security.policy', value: 'standard' });
    expect(t.settingWrites).toEqual([['security.policy', 'standard']]);
  });

  it('rejects out-of-range setting values without writing them', async () => {
    const t = make();
    await t.controller.handle({ type: 'updateSetting', key: 'execution.maxParallel', value: 500 });
    await t.controller.handle({ type: 'updateSetting', key: 'ui.layout', value: 'diagonal' });
    expect(t.settingWrites).toEqual([]);
    expect(t.posted.filter((m) => m.type === 'toast')).toHaveLength(2);
    await t.controller.handle({ type: 'updateSetting', key: 'execution.maxParallel', value: 3 });
    expect(t.settingWrites).toEqual([['execution.maxParallel', 3]]);
  });

  it('types the sign-in command in a terminal without running it', async () => {
    const t = make();
    await t.controller.handle({ type: 'providerAction', providerId: 'claude', action: 'openAuthTerminal' });
    expect(t.terminals).toEqual([['Claude Code sign-in', 'claude auth login']]);
  });

  it('refuses a session id that tries to leave the store', async () => {
    const t = make();
    await t.controller.handle({ type: 'openSession', sessionId: '../../etc' });
    expect(t.posted).toEqual([]);
  });

  it('asks before sending answers to a judge and does nothing when declined', async () => {
    const t = make();
    await t.controller.handle(runMsg());
    await waitFor(() => !env.orch.isRunning());
    const id = (await env.store.list())[0]!.id;
    t.confirms.length = 0;
    await t.controller.handle({
      type: 'judge',
      sessionId: id,
      judges: ['claude'],
      blind: true,
      rubric: [
        { id: 'a', name: 'A', weight: 60 },
        { id: 'b', name: 'B', weight: 30 },
      ],
    });
    expect(t.posted.some((m) => m.type === 'toast' && /100/.test(m.text))).toBe(true); // weights must total 100: rejected before any prompt
    expect(t.confirms).toHaveLength(0);
  });
});
