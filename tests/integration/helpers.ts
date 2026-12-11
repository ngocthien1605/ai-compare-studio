import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Orchestrator, type OrchestratorConfig, type OrchestratorEvent, type StartInput } from '../../src/core/orchestrator';
import { SessionStore } from '../../src/core/sessions';
import { ProviderRegistry, type ProviderSettings } from '../../src/providers/registry';

export const FIX = path.join(__dirname, '..', 'fixtures');

export function setup(over: { config?: Partial<OrchestratorConfig>; settings?: Partial<ProviderSettings> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-it-'));
  const store = new SessionStore(path.join(dir, 'store'));
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const settings: ProviderSettings = {
    enabled: ['claude', 'codex', 'copilot', 'pi', 'grok'],
    executablePaths: { claude: path.join(FIX, 'mock-claude.mjs'), codex: path.join(FIX, 'mock-codex.mjs'), copilot: path.join(FIX, 'mock-text.mjs') },
    models: {},
    customAgents: [],
    trustedCustom: {},
    ...over.settings,
  };
  const registry = new ProviderRegistry(() => settings);
  const config: OrchestratorConfig = {
    maxParallel: 4,
    timeoutSeconds: 20,
    globalTimeoutSeconds: 60,
    retryMaxAttempts: 0,
    securityPolicy: 'strict',
    allowUnrestricted: false,
    persistProviderSessions: false,
    ...over.config,
  };
  const orch = new Orchestrator({ registry, store, getConfig: () => config, scratchDir: scratch });
  const events: OrchestratorEvent[] = [];
  orch.onEvent((e) => events.push(e));
  return { dir, store, registry, orch, events, config, settings, scratch, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function input(over: Partial<StartInput> = {}): StartInput {
  return {
    prompt: { raw: 'Say pong', resolved: 'Say pong', variables: {}, unresolved: [] },
    contextMode: 'explicit',
    mode: 'compare',
    agents: [{ providerId: 'claude' }, { providerId: 'codex' }],
    workspace: { id: 'ws', name: 'ws', root: os.tmpdir() },
    ...over,
  };
}

export async function waitFor(cond: () => boolean, ms = 20000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
