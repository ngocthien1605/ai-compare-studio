import type { LaunchSpec } from '../infrastructure/process/resolve';
import { defaultExtraDirs } from '../infrastructure/process/resolve';
import type { ProviderStatus, RunStatus } from '../core/types';
import type { AdapterContext, ProviderAdapter } from './base';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import { GeminiAdapter } from './gemini';
import { PiAdapter } from './pi';
import { CopilotAdapter } from './copilot';
import { CustomAdapter, customAgentHash, parseCustomAgents } from './custom';

export interface ProviderSettings {
  enabled: string[];
  executablePaths: Record<string, string>;
  models: Record<string, string>;
  customAgents: unknown[];
  /** custom agent id -> config hash that the user trusted. */
  trustedCustom: Record<string, string>;
}

export class ProviderRegistry {
  private readonly builtins: ProviderAdapter[] = [new ClaudeAdapter(), new CodexAdapter(), new GeminiAdapter(), new PiAdapter(), new CopilotAdapter()];
  private readonly launches = new Map<string, LaunchSpec>();
  private readonly statuses = new Map<string, ProviderStatus>();
  private readonly lastRuns = new Map<string, NonNullable<ProviderStatus['lastRun']>>();
  readonly configErrors: string[] = [];

  constructor(
    private readonly getSettings: () => ProviderSettings,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private readonly listeners: (() => void)[] = [];
  private readonly loadingModels = new Set<string>();

  /** Called when information that arrives late (the model lists) has been added to a status. */
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  private loadModels(a: ProviderAdapter, launch: LaunchSpec, status: ProviderStatus): void {
    if (this.loadingModels.has(a.id)) return;
    this.loadingModels.add(a.id);
    void a
      .listModels(launch)
      .then((models) => {
        // Only apply when this status object is still the current one for the provider.
        if (this.statuses.get(a.id) === status) {
          status.models = models;
          this.listeners.forEach((f) => f());
        }
      })
      .catch(() => undefined)
      .finally(() => this.loadingModels.delete(a.id));
  }

  adapters(): ProviderAdapter[] {
    const s = this.getSettings();
    const { agents, errors } = parseCustomAgents(s.customAgents);
    this.configErrors.length = 0;
    this.configErrors.push(...errors);
    const builtinIds = new Set(this.builtins.map((b) => b.id));
    const custom = agents.filter((a) => !builtinIds.has(a.id)).map((a) => new CustomAdapter(a, () => this.getSettings().trustedCustom[a.id] === customAgentHash(a)));
    return [...this.builtins, ...custom];
  }

  get(id: string): ProviderAdapter | undefined {
    return this.adapters().find((a) => a.id === id);
  }

  context(id: string): AdapterContext {
    return { executablePath: this.getSettings().executablePaths[id] || undefined, env: this.env, extraDirs: defaultExtraDirs() };
  }

  launchFor(id: string): LaunchSpec | undefined {
    return this.launches.get(id);
  }

  getCached(): ProviderStatus[] {
    return this.adapters().map((a) => this.statuses.get(a.id) ?? this.placeholder(a));
  }

  private readonly authEvidence = new Map<string, 'ok' | 'failed'>();

  /** What a real run showed about sign-in: 'ok' after a run that produced an answer, 'failed' after the CLI rejected the sign-in. */
  noteAuth(providerId: string, evidence: 'ok' | 'failed'): void {
    this.authEvidence.set(providerId, evidence);
    const a = this.adapters().find((x) => x.id === providerId);
    const s = this.statuses.get(providerId);
    if (!a || !s) return;
    this.finalize(a, s);
    this.listeners.forEach((f) => f());
  }

  /** Applies run evidence to the sign-in state and derives the health shown to the user. */
  private finalize(a: ProviderAdapter, status: ProviderStatus): void {
    const ev = this.authEvidence.get(a.id);
    if (status.installed && ev === 'failed') status.auth = { state: 'unauthenticated', detail: 'The last run was rejected by the CLI as not signed in. This is forgotten when you press Re-check.' };
    else if (status.installed && ev === 'ok' && status.auth.state === 'unknown') status.auth = { state: 'authenticated', detail: 'Confirmed by a successful run in this session.' };
    status.health = a.getHealthStatus(status);
    if (status.installed && ev === 'failed' && status.health.state === 'needs-setup')
      status.health.message = `The last run was rejected as not signed in. ${a.loginHint} If you have signed in since, press Re-check, then Test connection.`;
    if (a instanceof CustomAdapter && !status.trusted)
      status.health = { state: 'needs-setup', message: 'Not trusted yet. Review the configuration and trust it to enable.', checkedAt: status.health.checkedAt };
  }

  recordRun(providerId: string, sessionId: string, status: RunStatus): void {
    this.lastRuns.set(providerId, { status, at: new Date().toISOString(), sessionId });
    const s = this.statuses.get(providerId);
    if (s) s.lastRun = this.lastRuns.get(providerId);
  }

  private placeholder(a: ProviderAdapter): ProviderStatus {
    const enabled = this.getSettings().enabled.includes(a.id) || a.isCustom;
    return {
      id: a.id,
      displayName: a.displayName,
      enabled,
      installed: false,
      auth: { state: 'unknown', detail: 'Not checked yet.' },
      capabilities: a.getCapabilities(),
      health: { state: 'needs-setup', message: 'Not checked yet. Press Refresh.', checkedAt: new Date().toISOString() },
      docsUrl: a.docsUrl,
      installHint: a.installHint,
      loginHint: a.loginHint,
      isCustom: a.isCustom,
      models: { supported: false, list: [], note: '' },
    };
  }

  async refresh(only?: string): Promise<ProviderStatus[]> {
    const s = this.getSettings();
    const targets = this.adapters().filter((a) => !only || a.id === only);
    // A failed run only shows what happened then. The user may have signed in since, so a re-check starts from "unverified" again.
    for (const a of targets) if (this.authEvidence.get(a.id) === 'failed') this.authEvidence.delete(a.id);
    await Promise.all(
      targets.map(async (a) => {
        const ctx = this.context(a.id);
        const enabled = s.enabled.includes(a.id) || a.isCustom;
        const det = await a.detectInstallation(ctx);
        const status: ProviderStatus = this.placeholder(a);
        status.enabled = enabled;
        status.defaultModel = s.models[a.id] || undefined;
        status.lastRun = this.lastRuns.get(a.id);
        if (det.installed && det.launch) {
          this.launches.set(a.id, det.launch);
          status.installed = true;
          status.executablePath = det.launch.resolvedFrom;
          const [version, auth] = await Promise.all([
            a.getVersion(det.launch).catch(() => undefined),
            a.getAuthenticationStatus(det.launch, ctx).catch((e: unknown) => ({ state: 'unknown' as const, detail: String(e) })),
          ]);
          status.version = version;
          status.auth = auth;
          // Model lists can be slow (Codex prints a large catalog). They load in the background and never delay a run.
          this.loadModels(a, det.launch, status);
        } else {
          this.launches.delete(a.id);
          status.auth = { state: 'unknown', detail: det.error ?? 'Not installed.' };
        }
        if (a instanceof CustomAdapter) status.trusted = s.trustedCustom[a.id] === customAgentHash(a.config);
        this.finalize(a, status);
        this.statuses.set(a.id, status);
      }),
    );
    return this.getCached();
  }
}
