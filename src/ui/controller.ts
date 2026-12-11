import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import type { Orchestrator, OrchestratorEvent } from '../core/orchestrator';
import { securityProblems } from '../core/orchestrator';
import type { SessionStore } from '../core/sessions';
import { buildContext } from '../core/context';
import { composePrompt } from '../core/prompt';
import { resolvePrompt } from '../core/promptVars';
import { exportSession } from '../core/export';
import { validateRubric } from '../core/evaluation';
import { createWorktrees, inspectRepo, removeWorktree } from '../core/worktree';
import type { PromptLibrary } from '../core/promptLibrary';
import type { ContextItemRef, ContextManifest, ProviderStatus, RunRecord } from '../core/types';
import { git } from '../infrastructure/git/git';
import type { Logger } from '../infrastructure/logging/logger';
import { redactSecrets } from '../infrastructure/security/redact';
import { isInside } from '../infrastructure/security/paths';
import { UnsupportedError } from '../providers/base';
import { customAgentHash, CustomAdapter } from '../providers/custom';
import type { ProviderRegistry } from '../providers/registry';
import { ToHost, type PromptPreview, type ToHostMessage, type ToWebview } from '../shared/protocol';
import type { StudioService } from '../services/studio';
import type { StudioSettings } from '../services/settings';
import { renderDiagnostics } from '../services/diagnostics';
import type { HostApi } from './hostApi';

/** Who receives the data when an agent runs. The extension itself sends nothing over the network. */
export const PROVIDER_PARTY: Record<string, string> = {
  claude: 'Anthropic (Claude model inference, through the local Claude Code CLI)',
  codex: 'OpenAI (Codex model inference, through the local Codex CLI)',
  copilot: 'GitHub / Microsoft (Copilot service, through the local Copilot CLI)',
  pi: 'the model provider configured in PI (through the local PI CLI)',
  grok: 'xAI, or Cursor if you signed in to Grok through cursor.com (through the local Grok CLI)',
};

const LOGIN_COMMAND: Record<string, string> = {
  claude: 'claude auth login',
  codex: 'codex login',
  copilot: 'copilot',
  pi: 'pi auth login',
  grok: 'grok login',
};

export interface ControllerDeps {
  host: HostApi;
  registry: ProviderRegistry;
  orch: Orchestrator;
  studio: StudioService;
  store: SessionStore;
  library: PromptLibrary;
  getSettings: () => StudioSettings;
  post: (m: ToWebview) => void;
  logger: Logger;
  storageRoot: string;
}

const SETTING_VALIDATORS: Record<string, z.ZodTypeAny> = {
  'providers.enabled': z.array(z.string().max(40)).max(30),
  'providers.default': z.array(z.string().max(40)).max(30),
  'execution.defaultMode': z.enum(['compare', 'implement']),
  'execution.contextMode': z.enum(['explicit', 'workspace']),
  'execution.maxParallel': z.number().int().min(1).max(8),
  'execution.timeoutSeconds': z.number().int().min(10).max(7200),
  'execution.globalTimeoutSeconds': z.number().int().min(10).max(14400),
  'execution.retryMaxAttempts': z.number().int().min(0).max(3),
  'ui.layout': z.enum(['two', 'three', 'four', 'grid', 'stacked', 'focus']),
  'sessions.retentionDays': z.number().int().min(0).max(3650),
  'logging.level': z.enum(['error', 'warn', 'info', 'debug']),
  'context.maxBytes': z.number().int().min(1000).max(5_000_000),
  'context.ignorePatterns': z.array(z.string().max(200)).max(200),
  'context.redactSecrets': z.boolean(),
  'evaluation.blind': z.boolean(),
  'evaluation.judges': z.array(z.string().max(40)).max(10),
  'evaluation.defaultRubric': z.array(z.object({ id: z.string(), name: z.string(), weight: z.number() })).min(1),
  'export.includeRawLogs': z.boolean(),
  'security.policy': z.enum(['strict', 'standard']),
  'security.allowUnrestrictedAgents': z.boolean(),
};
const SECURITY_KEYS = new Set(['security.policy', 'security.allowUnrestrictedAgents', 'export.includeRawLogs', 'context.redactSecrets']);

export class StudioController {
  private pending = new Map<string, { patch: Record<string, unknown>; delta: string; sessionId: string; runId: string }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = { sessions: [] as (() => void)[], activity: [] as ((running: boolean) => void)[] };
  private lastRunning = false;
  private currentSessionId: string | undefined;
  /** Files outside the workspace that the user chose in the native file dialog during this session. */
  private readonly externalPicks = new Set<string>();

  constructor(private readonly d: ControllerDeps) {
    d.orch.onEvent((e) => this.onOrchestratorEvent(e));
  }

  onSessionsChanged(fn: () => void): void {
    this.listeners.sessions.push(fn);
  }
  onActivity(fn: (running: boolean) => void): void {
    this.listeners.activity.push(fn);
  }
  /** The user explicitly chose this file outside the workspace (for example from the Explorer menu). */
  allowExternal(absPath: string): void {
    this.externalPicks.add(absPath);
  }
  get activeSessionId(): string | undefined {
    return this.currentSessionId;
  }

  // ---------- plumbing ----------

  private toast(level: 'info' | 'warn' | 'error', text: string): void {
    this.d.post({ type: 'toast', level, text });
  }

  private onOrchestratorEvent(e: OrchestratorEvent): void {
    if (e.type === 'session') {
      this.d.post({ type: 'session', session: e.session });
      this.afterSessionsChange();
    } else {
      const key = e.runId;
      const cur = this.pending.get(key) ?? { patch: {}, delta: '', sessionId: e.sessionId, runId: e.runId };
      Object.assign(cur.patch, e.patch);
      if (e.textDelta) cur.delta += e.textDelta;
      // A full text replacement makes earlier deltas meaningless.
      if (e.patch && 'text' in e.patch) cur.delta = '';
      this.pending.set(key, cur);
      const urgent = e.patch.status !== undefined;
      if (urgent) this.flush();
      else this.timer ??= setTimeout(() => this.flush(), 60);
      if (urgent) this.afterSessionsChange();
    }
    const running = this.d.orch.isRunning();
    if (running !== this.lastRunning) {
      this.lastRunning = running;
      this.listeners.activity.forEach((f) => f(running));
    }
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const p of this.pending.values()) this.d.post({ type: 'runPatch', sessionId: p.sessionId, runId: p.runId, patch: p.patch, textDelta: p.delta || undefined });
    this.pending.clear();
  }

  private afterSessionsChange(): void {
    this.listeners.sessions.forEach((f) => f());
  }

  async providersWithState(): Promise<ProviderStatus[]> {
    return this.d.registry.getCached();
  }

  hostVariables() {
    const ws = this.d.host.workspace();
    const ed = this.d.host.activeEditor();
    return {
      workspaceName: ws?.name ?? '',
      currentFile: ed?.relPath ?? ed?.path ?? '',
      selectedText: (ed?.selectedText ?? '').slice(0, 20000),
      language: ed?.language ?? '',
      gitBranch: '',
    };
  }

  async init(): Promise<void> {
    const ws = this.d.host.workspace();
    const vars = this.hostVariables();
    if (ws) vars.gitBranch = (await git(ws.root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? '';
    const sessions = await this.d.store.list();
    this.d.post({
      type: 'init',
      payload: {
        providers: await this.providersWithState(),
        sessions,
        library: await this.d.library.list(),
        settings: this.d.getSettings(),
        workspace: { name: ws?.name ?? '(no folder)', trusted: this.d.host.isTrusted(), hasFolder: !!ws },
        variables: vars,
        activeSessionId: this.currentSessionId,
      },
    });
    void this.d.registry.refresh().then(() => this.d.post({ type: 'providers', providers: this.d.registry.getCached() }));
  }

  // ---------- message entry point ----------

  /** Validate and run one message from the webview. Invalid messages are logged and dropped. */
  async handle(raw: unknown): Promise<void> {
    const parsed = ToHost.safeParse(raw);
    if (!parsed.success) {
      this.d.logger.warn(
        `Dropped invalid webview message: ${parsed.error.issues
          .slice(0, 2)
          .map((i) => i.path.join('.') + ' ' + i.message)
          .join('; ')}`,
      );
      return;
    }
    const m = parsed.data;
    try {
      await this.dispatch(m);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.d.logger.error(`message ${m.type} failed`, e);
      this.toast('error', msg);
      this.d.post({ type: 'busy', busy: false });
    }
  }

  private async dispatch(m: ToHostMessage): Promise<void> {
    const h = this.d.host;
    switch (m.type) {
      case 'ready':
        return this.init();
      case 'refreshProviders': {
        this.d.post({ type: 'busy', busy: true, what: 'Checking agents' });
        await this.d.registry.refresh(m.providerId);
        this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
        this.d.post({ type: 'busy', busy: false });
        return;
      }
      case 'providerAction':
        return this.providerAction(m.providerId, m.action);
      case 'previewPrompt':
        return this.preview(m);
      case 'run':
        return this.run(m);
      case 'cancel':
        if (m.runId) await this.d.orch.cancelRun(m.sessionId, m.runId);
        else await this.d.orch.cancelSession(m.sessionId);
        return;
      case 'cancelAll':
        await this.d.orch.cancelAll();
        return;
      case 'retry': {
        this.requireTrust();
        const s = await this.d.orch.loadSession(m.sessionId);
        if (s?.runs.some((r) => r.role === 'implementation' && (m.runIds?.includes(r.runId) ?? true) && r.status !== 'COMPLETED')) {
          this.toast('warn', 'Implementation runs are not retried automatically because they may already have changed files. Start a new session instead.');
        }
        void this.d.orch.retry(m.sessionId, m.runIds ?? 'failed').catch((e) => this.toast('error', (e as Error).message));
        return;
      }
      case 'continue': {
        this.requireTrust();
        void this.d.studio.continueRun(m.sessionId, m.runId, m.text).catch((e) => this.toast('error', (e as Error).message));
        return;
      }
      case 'judge': {
        this.requireTrust();
        const v = validateRubric(m.rubric);
        if (!v.ok) return this.toast('error', v.errors.join(' '));
        if (!(await this.confirmDispatch(m.sessionId, m.judges, 'The judge prompt contains the original prompt and every candidate answer.'))) return;
        this.d.post({ type: 'busy', busy: true, what: 'AI judge is evaluating' });
        try {
          const res = await this.d.studio.runJudge(m.sessionId, { judges: m.judges, rubric: m.rubric, blind: m.blind, excludeSelf: true });
          const bad = res.filter((r) => r.parseError);
          if (bad.length) this.toast('warn', `${bad.length} judge answer(s) had problems: ${bad[0]!.parseError}`);
        } finally {
          this.d.post({ type: 'busy', busy: false });
        }
        return this.pushSession(m.sessionId);
      }
      case 'crossReview': {
        this.requireTrust();
        if (!(await this.confirmDispatch(m.sessionId, m.reviewers, 'Reviewers receive the original prompt and the answers they review.'))) return;
        this.d.post({ type: 'busy', busy: true, what: 'Cross review running' });
        try {
          await this.d.studio.runCrossReview(m.sessionId, { reviewers: m.reviewers, strategy: m.strategy, custom: m.custom });
        } finally {
          this.d.post({ type: 'busy', busy: false });
        }
        return this.pushSession(m.sessionId);
      }
      case 'synthesize': {
        this.requireTrust();
        if (!(await this.confirmDispatch(m.sessionId, [m.providerId], 'The consolidating agent receives all answers, reviews and scores.'))) return;
        this.d.post({ type: 'busy', busy: true, what: 'Consolidating' });
        try {
          await this.d.studio.synthesize(m.sessionId, m.providerId);
        } finally {
          this.d.post({ type: 'busy', busy: false });
        }
        return this.pushSession(m.sessionId);
      }
      case 'workflow': {
        this.requireTrust();
        const targets = [...new Set([...m.reviewers, ...m.judges, m.synthesizer])];
        if (!(await this.confirmDispatch(m.sessionId, targets, 'The workflow sends the original prompt and all answers to the reviewers, judges and the consolidating agent.'))) return;
        this.d.post({ type: 'busy', busy: true, what: 'Workflow running' });
        try {
          await this.d.studio.runWorkflow(
            m.sessionId,
            {
              ...m,
              approve: (summary) =>
                h.confirm({ message: 'Approve the consolidated result?', detail: summary + '\n\nApproval only records your decision. Nothing is merged, pushed or deployed.', ok: 'Approve' }),
            },
            () => void this.pushSession(m.sessionId),
          );
        } finally {
          this.d.post({ type: 'busy', busy: false });
        }
        return this.pushSession(m.sessionId);
      }
      case 'exportSession':
        return this.export(m.sessionId, m.formats);
      case 'listSessions':
        this.d.post({ type: 'sessions', sessions: await this.d.store.list() });
        return;
      case 'openSession':
        return this.openSession(m.sessionId);
      case 'renameSession': {
        const s = await this.d.store.rename(m.sessionId, m.title);
        const live = this.d.orch.getSession(m.sessionId);
        if (live && s) live.title = s.title;
        this.afterSessionsChange();
        this.d.post({ type: 'sessions', sessions: await this.d.store.list() });
        return;
      }
      case 'duplicateSession': {
        const c = await this.d.store.duplicate(m.sessionId);
        this.afterSessionsChange();
        this.d.post({ type: 'sessions', sessions: await this.d.store.list() });
        if (c) this.toast('info', `Copied as "${c.title}".`);
        return;
      }
      case 'deleteSession':
        return this.deleteSession(m.sessionId);
      case 'rerunSession': {
        const s = await this.d.store.load(m.sessionId);
        if (!s) return this.toast('error', 'Session not found.');
        this.d.post({ type: 'promptText', text: s.prompt.raw, source: `session ${s.title}` });
        this.d.post({ type: 'navigate', page: 'compare' });
        return;
      }
      case 'pickContext':
        return this.pickContext(m.kind);
      case 'previewContext':
        return this.previewContext(m.items, m.mode);
      case 'promptFrom':
        return this.promptFrom(m.source);
      case 'savePromptFile': {
        const p = await h.savePromptFile(m.text);
        if (p) this.toast('info', `Saved ${path.basename(p)}`);
        return;
      }
      case 'libSave':
        await this.d.library.upsert({ id: m.template.builtin ? undefined : m.template.id, title: m.template.title, category: m.template.category, tags: m.template.tags, body: m.template.body });
        return this.pushLibrary();
      case 'libDelete':
        if (await h.confirm({ message: 'Delete this prompt template?', ok: 'Delete' })) await this.d.library.delete(m.id);
        return this.pushLibrary();
      case 'libFavorite':
        await this.d.library.toggleFavorite(m.id);
        return this.pushLibrary();
      case 'libDuplicate':
        await this.d.library.duplicate(m.id);
        return this.pushLibrary();
      case 'libImport': {
        const text = await h.openJsonFile();
        if (!text) return;
        try {
          const n = await this.d.library.importJson(text);
          this.toast('info', `Imported ${n} template(s).`);
        } catch (e) {
          this.toast('error', `Import failed: ${(e as Error).message}`);
        }
        return this.pushLibrary();
      }
      case 'libExport': {
        const p = await h.saveTextFile('ai-compare-prompts.json', await this.d.library.exportJson());
        if (p) this.toast('info', `Exported to ${p}`);
        return;
      }
      case 'libUse': {
        const t = await this.d.library.get(m.id);
        if (t) {
          this.d.post({ type: 'promptText', text: t.body, source: `template ${t.title}` });
          this.d.post({ type: 'navigate', page: 'compare' });
        }
        return;
      }
      case 'wtInspect':
        return this.inspectWorktrees();
      case 'wtOpen': {
        const run = await this.findRun(m.sessionId, m.runId);
        if (run?.worktree) await h.openFolderWindow(run.worktree.path);
        return;
      }
      case 'wtCleanup':
        return this.cleanupWorktree(m.sessionId, m.runId);
      case 'openArtifact':
        return this.openArtifact(m.sessionId, m.runId, m.kind);
      case 'diffRuns': {
        const [a, b] = await Promise.all([this.findRun(m.sessionId, m.runIdA), this.findRun(m.sessionId, m.runIdB)]);
        if (!a || !b) return this.toast('error', 'Run not found.');
        await h.diff(`${a.providerId}.md`, a.text, `${b.providerId}.md`, b.text, `${a.providerId} vs ${b.providerId}`);
        return;
      }
      case 'saveResponse': {
        const run = await this.findRun(m.sessionId, m.runId);
        if (!run) return;
        const p = await h.saveTextFile(`${run.providerId}-response.md`, run.text);
        if (p) this.toast('info', `Saved ${path.basename(p)}`);
        return;
      }
      case 'copy':
        await h.copy(m.text);
        return;
      case 'updateSetting':
        return this.updateSetting(m.key, m.value);
      case 'openVsCodeSettings':
        h.openSettingsUi();
        return;
      case 'runDiagnostics': {
        const report = await this.diagnostics();
        this.d.post({ type: 'diagnostics', report });
        return;
      }
      case 'openOutput':
        h.showOutput();
        return;
    }
  }

  // ---------- helpers ----------

  private requireTrust(): void {
    if (!this.d.host.isTrusted()) throw new Error('This workspace is not trusted. Trust it (Manage Workspace Trust) before running agents, because agents read files and can run tools.');
  }

  private async findRun(sessionId: string, runId: string): Promise<RunRecord | undefined> {
    return (await this.d.orch.loadSession(sessionId))?.runs.find((r) => r.runId === runId);
  }

  async pushSession(sessionId: string): Promise<void> {
    const s = await this.d.orch.loadSession(sessionId);
    if (s) this.d.post({ type: 'session', session: s });
  }

  private async pushLibrary(): Promise<void> {
    this.d.post({ type: 'library', templates: await this.d.library.list() });
  }

  async diagnostics(): Promise<string> {
    await this.d.registry.refresh();
    return renderDiagnostics({
      providers: this.d.registry.getCached(),
      settings: this.d.getSettings(),
      storageRoot: this.d.storageRoot,
      trusted: this.d.host.isTrusted(),
      workspace: this.d.host.workspace()?.root,
      configErrors: this.d.registry.configErrors,
    });
  }

  // ---------- provider actions ----------

  private async providerAction(id: string, action: string): Promise<void> {
    const h = this.d.host;
    const adapter = this.d.registry.get(id);
    if (!adapter) return this.toast('error', `Unknown provider ${id}.`);
    const s = this.d.getSettings();
    switch (action) {
      case 'openDocs':
        return h.openExternal(adapter.docsUrl);
      case 'installHelp':
        this.toast('info', adapter.installHint + ' The extension never installs tools on its own.');
        return;
      case 'openAuthTerminal': {
        const cmd = LOGIN_COMMAND[id];
        if (!cmd) return this.toast('info', 'This agent handles its own sign-in.');
        h.openTerminal(`${adapter.displayName} sign-in`, cmd);
        this.toast('info', `A terminal was opened with "${cmd}" typed in. Press Enter to run it.`);
        return;
      }
      case 'configurePath': {
        const p = await h.pickFile(`Select the ${adapter.displayName} executable`);
        if (!p) return;
        if (!(await h.confirm({ message: `Use "${p}" to run ${adapter.displayName}?`, detail: 'This program will be started with your prompts. Only choose files you trust.', ok: 'Use this file' })))
          return;
        await h.updateSetting('providers.executablePaths', { ...s.providers.executablePaths, [id]: p });
        await this.d.registry.refresh(id);
        this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
        return;
      }
      case 'configureModel': {
        const v = await h.promptInput({ title: `Default model for ${adapter.displayName}`, value: s.providers.models[id] ?? '', prompt: 'Leave empty for the CLI default.' });
        if (v === undefined) return;
        const next = { ...s.providers.models };
        if (v.trim()) next[id] = v.trim();
        else delete next[id];
        await h.updateSetting('providers.models', next);
        await this.d.registry.refresh(id);
        this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
        return;
      }
      case 'toggle': {
        const enabled = s.providers.enabled.includes(id) ? s.providers.enabled.filter((x) => x !== id) : [...s.providers.enabled, id];
        await h.updateSetting('providers.enabled', enabled);
        await this.d.registry.refresh(id);
        this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
        return;
      }
      case 'trust': {
        if (!(adapter instanceof CustomAdapter)) return;
        const c = adapter.config;
        const ok = await h.confirm({
          message: `Trust custom agent "${c.displayName}"?`,
          detail: `It will run this program with your prompts:\n\n${c.executable} ${c.args.join(' ')}\n\nInput: ${c.inputMode}, output: ${c.outputMode}, folder: ${c.cwdPolicy}, environment variables passed: ${c.envRefs.join(', ') || 'none'}.\nRead-only is ${c.attestedReadOnly ? 'claimed by you but not enforced' : 'not claimed'}.\nTrust is removed if this configuration changes.`,
          ok: 'Trust and enable',
        });
        if (!ok) return;
        await h.setState('trustedCustom', { ...h.getState<Record<string, string>>('trustedCustom', {}), [id]: customAgentHash(c) });
        await this.d.registry.refresh(id);
        this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
        return;
      }
      case 'test': {
        this.requireTrust();
        const ok = await h.confirm({
          message: `Send a one-word test prompt to ${adapter.displayName}?`,
          detail: `Sends: "Reply with exactly the word: pong". It goes to ${PROVIDER_PARTY[id] ?? 'the agent you configured'} and may use a small amount of your quota. A "Connection test" session is saved.`,
          ok: 'Send test',
        });
        if (!ok) return;
        await this.startRun({
          type: 'run',
          prompt: 'Reply with exactly the word: pong',
          title: `Connection test: ${adapter.displayName}`,
          mode: 'compare',
          contextMode: 'explicit',
          agents: [{ providerId: id }],
          contextItems: [],
          variables: {},
          skipConfirm: true,
        });
        return;
      }
    }
  }

  // ---------- context ----------

  private async pickContext(kind: string): Promise<void> {
    const h = this.d.host;
    const items: ContextItemRef[] = [];
    const uid = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const ws = this.d.host.workspace();
    if (kind === 'files' || kind === 'folder') {
      for (const p of await h.pickPaths(kind === 'files' ? 'files' : 'folder')) {
        const inside = !!ws && isInside(ws.root, p);
        if (!inside) this.externalPicks.add(p);
        const rel = inside && ws ? path.relative(ws.root, p).split(path.sep).join('/') : p;
        items.push({ id: uid(), kind: kind === 'files' ? 'file' : 'folder', path: rel || '.', label: rel || '.' });
      }
    } else if (kind === 'activeEditor' || kind === 'selection') {
      const ed = await h.currentFile();
      if (!ed) return this.toast('warn', 'No text file is open. Open a file in the editor first (the studio itself is not a text file), then click this button again.');
      const text = kind === 'selection' ? ed.selectedText : ed.text;
      if (!text) return this.toast('warn', 'Nothing is selected. Selecting text only works in a normal text editor, not in a rendered preview.');
      items.push({ id: uid(), kind, label: `${kind === 'selection' ? 'Selection of ' : ''}${ed.relPath ?? 'editor'}`, text, language: ed.language });
    } else if (kind === 'gitDiff' || kind === 'gitStatus') {
      if (!ws) return this.toast('warn', 'Open a folder first.');
      const r = kind === 'gitDiff' ? await git(ws.root, ['diff', 'HEAD']) : await git(ws.root, ['status', '--short']);
      if (!r.ok) return this.toast('warn', `Git said: ${r.stderr.trim() || 'not a repository'}`);
      if (!r.stdout.trim()) return this.toast('info', kind === 'gitDiff' ? 'There are no uncommitted changes.' : 'The working tree is clean.');
      items.push({ id: uid(), kind, label: kind === 'gitDiff' ? 'git diff HEAD' : 'git status', text: r.stdout.slice(0, 390000) });
    }
    if (items.length) this.d.post({ type: 'contextItems', items });
  }

  private async previewContext(items: ContextItemRef[], mode: 'explicit' | 'workspace'): Promise<void> {
    const ws = this.d.host.workspace();
    const s = this.d.getSettings();
    const built = await buildContext(items, {
      workspaceRoot: ws?.root ?? process.cwd(),
      maxBytes: s.context.maxBytes,
      ignorePatterns: s.context.ignorePatterns,
      redact: s.context.redactSecrets,
      mode,
      allowOutside: [...this.externalPicks],
    });
    this.d.post({ type: 'contextManifest', manifest: built.manifest });
  }

  private async promptFrom(source: 'file' | 'activeEditor' | 'selection'): Promise<void> {
    const h = this.d.host;
    if (source === 'file') {
      const f = await h.openPromptFile();
      if (f) this.d.post({ type: 'promptText', text: f.text, source: path.basename(f.path) });
      return;
    }
    const ed = await h.currentFile();
    const text = source === 'selection' ? ed?.selectedText : ed?.text;
    if (!text)
      return this.toast(
        'warn',
        source === 'selection'
          ? 'Nothing is selected. Selecting text only works in a normal text editor, not in a rendered preview.'
          : 'No text file is open. Open a file first, then click this button again.',
      );
    this.d.post({ type: 'promptText', text, source: source === 'selection' ? 'selected text' : 'active editor' });
  }

  // ---------- preview & dispatch ----------

  private async buildAgentPlan(m: {
    prompt: string;
    variables: Record<string, string>;
    contextItems: ContextItemRef[];
    contextMode: 'explicit' | 'workspace';
    agents: { providerId: string; model?: string | undefined }[];
    sharedInstructions?: string | undefined;
    perAgentInstructions?: Record<string, string> | undefined;
    mode: 'compare' | 'implement';
  }) {
    const ws = this.d.host.workspace();
    const s = this.d.getSettings();
    const vars: Record<string, string> = { ...this.hostVariables() };
    if (ws) vars.gitBranch = (await git(ws.root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? '';
    // Only these two are user-provided; everything else comes from the editor so the webview cannot spoof it.
    for (const k of ['taskDescription', 'framework']) if (m.variables[k]) vars[k] = m.variables[k]!;
    const resolved = resolvePrompt(m.prompt, vars);
    const built = await buildContext(m.contextItems, {
      workspaceRoot: ws?.root ?? process.cwd(),
      maxBytes: s.context.maxBytes,
      ignorePatterns: s.context.ignorePatterns,
      redact: s.context.redactSecrets,
      mode: m.contextMode,
      allowOutside: [...this.externalPicks],
    });
    const access = m.mode === 'implement' ? ('workspace-write' as const) : m.contextMode === 'workspace' ? ('read-only' as const) : ('no-tools' as const);
    const perAgent = m.agents.map((a) => {
      const adapter = this.d.registry.get(a.providerId);
      const composed = composePrompt({ userPrompt: resolved.text, contextText: built.text, sharedInstructions: m.sharedInstructions, agentInstructions: m.perAgentInstructions?.[a.providerId] });
      let security: PromptPreview['perAgent'][number]['security'];
      let blocked: string | undefined;
      let problems: string[] = [];
      let transforms = composed.transformations;
      if (adapter) {
        try {
          const req = adapter.buildExecutionRequest({
            prompt: composed.text,
            cwd: ws?.root ?? '',
            access,
            model: a.model,
            allowUnrestricted: s.security.allowUnrestrictedAgents,
            promptFilePath: 'prompt.md',
          });
          security = { access: req.security.access, enforced: req.security.enforced, notEnforced: req.security.notEnforced };
          transforms = [...transforms, ...req.transformations];
        } catch (e) {
          blocked = e instanceof UnsupportedError || e instanceof Error ? e.message : String(e);
        }
        const p = securityProblems(adapter, access, s.security.allowUnrestrictedAgents);
        problems = [...p.hard, ...p.soft];
        if (p.hard.length) blocked = blocked ?? p.hard.join(' ');
        else if (p.soft.length && s.security.policy === 'strict') blocked = blocked ?? `Blocked by the strict security policy: ${p.soft.join(' ')}`;
        if (adapter instanceof CustomAdapter && !this.d.registry.getCached().find((x) => x.id === a.providerId)?.trusted) blocked = blocked ?? 'Custom agent is not trusted yet (Agents page).';
      } else blocked = 'Unknown provider.';
      return {
        providerId: a.providerId,
        displayName: adapter?.displayName ?? a.providerId,
        chars: composed.text.length,
        hash: composed.hash,
        transformations: transforms,
        security,
        problems,
        blocked,
        composedText: composed.text,
      };
    });
    return { resolved, built, perAgent, access, vars };
  }

  private disclosure(plan: Awaited<ReturnType<StudioController['buildAgentPlan']>>, m: { contextMode: string; mode: string }): string[] {
    const lines: string[] = [];
    const who = plan.perAgent.map((a) => `${a.displayName}: ${PROVIDER_PARTY[a.providerId] ?? 'whatever this custom program does'}`);
    lines.push(
      `The prompt (${plan.resolved.text.length} characters) ${plan.built.manifest.included.length ? `and ${plan.built.manifest.included.length} attached item(s) (${plan.built.manifest.serializedBytes} bytes)` : ''} will be sent to:`,
      ...who.map((w) => '  • ' + w),
    );
    lines.push('AI Compare Studio itself makes no network requests and has no telemetry. The data leaves your machine because each agent CLI contacts its own provider.');
    if (m.contextMode === 'workspace')
      lines.push(
        'Workspace mode: the agents can also read other files in the workspace with their own tools, and may send what they read to their provider. Attached-context filtering does not limit this.',
      );
    if (m.mode === 'implement') lines.push('Implementation mode: agents can edit files, but only inside their own Git worktree. They share your machine, database and credentials.');
    return lines;
  }

  private async preview(m: Extract<ToHostMessage, { type: 'previewPrompt' }>): Promise<void> {
    const plan = await this.buildAgentPlan(m);
    const warnings = [...plan.built.manifest.warnings];
    if (plan.resolved.unresolved.length) warnings.push(`Placeholders left as they are: ${plan.resolved.unresolved.map((u) => '{{' + u + '}}').join(', ')}`);
    const pv: PromptPreview = {
      resolvedPrompt: plan.resolved.text,
      used: plan.resolved.used,
      unresolved: plan.resolved.unresolved,
      contextBytes: plan.built.manifest.serializedBytes,
      contextHash: plan.built.manifest.hash,
      estimatedTokens: Math.ceil((plan.resolved.text.length + plan.built.manifest.serializedBytes) / 4),
      manifest: plan.built.manifest,
      perAgent: plan.perAgent.map(({ composedText: _c, ...rest }) => rest),
      disclosure: this.disclosure(plan, m),
      warnings,
    };
    this.d.post({ type: 'preview', preview: pv });
  }

  private async run(m: Extract<ToHostMessage, { type: 'run' }>): Promise<void> {
    await this.startRun({ ...m, skipConfirm: false });
  }

  private async startRun(m: Extract<ToHostMessage, { type: 'run' }> & { skipConfirm: boolean }): Promise<void> {
    this.requireTrust();
    const h = this.d.host;
    const ws = h.workspace();
    if (!ws) throw new Error('Open a folder or workspace first.');
    const s = this.d.getSettings();
    const known = m.agents.filter((a) => this.d.registry.get(a.providerId));
    if (known.length !== m.agents.length) throw new Error('One of the selected agents does not exist.');
    const plan = await this.buildAgentPlan({ ...m, agents: m.agents });
    const blocked = plan.perAgent.filter((a) => a.blocked);
    // Blocked agents are still started so that the session records why they did not run.
    if (blocked.length === plan.perAgent.length) {
      throw new Error(`Nothing can run: ${blocked.map((b) => b.displayName + ': ' + b.blocked).join(' | ')}`);
    }
    const warnings: string[] = [];
    if (plan.resolved.unresolved.length) warnings.push(`Placeholders will be sent as written: ${plan.resolved.unresolved.map((u) => '{{' + u + '}}').join(', ')}`);
    warnings.push(...plan.built.manifest.warnings);
    if (m.contextMode === 'explicit' && m.mode === 'compare') {
      for (const a of plan.perAgent)
        if (a.security?.notEnforced.length && a.providerId === 'codex') warnings.push(`${a.displayName}: cannot switch its tools off; the read-only sandbox blocks writes.`);
    }
    const ack = new Set(h.getState<string[]>('acknowledgedProviders', []));
    const firstTime = m.agents.some((a) => !ack.has(a.providerId));
    const needsConfirm = !m.skipConfirm && (firstTime || m.contextItems.length > 0 || m.contextMode === 'workspace' || m.mode === 'implement');
    if (needsConfirm) {
      const ok = await h.confirm({
        message: `Send this to ${plan.perAgent.length} agent(s)?`,
        detail: [...this.disclosure(plan, m), ...(warnings.length ? ['', 'Warnings:', ...warnings.map((w) => '  • ' + w)] : [])].join('\n'),
        ok: 'Send',
      });
      if (!ok) return;
      await h.setState('acknowledgedProviders', [...new Set([...ack, ...m.agents.map((a) => a.providerId)])]);
    }

    let worktrees: Record<string, import('../core/types').WorktreeRef> | undefined;
    const repo = await inspectRepo(ws.root);
    const base = repo.head;
    const branch = repo.branch;
    if (m.mode === 'implement') {
      if (!repo.isRepo || !repo.root || !repo.head) throw new Error(repo.warnings[0] ?? 'Implementation mode needs a Git repository with at least one commit.');
      if (repo.warnings.length && !(await h.confirm({ message: 'Create isolated worktrees?', detail: repo.warnings.join('\n\n'), ok: 'Continue' }))) return;
      const sessionTag = `w${Date.now().toString(36)}`;
      const root = s.worktree.root || path.join(path.dirname(repo.root), '.ai-compare-worktrees', path.basename(repo.root));
      const runnable = plan.perAgent.filter((a) => !a.blocked).map((a) => a.providerId);
      worktrees = await createWorktrees(repo.root, root, sessionTag, runnable, repo.head);
    }

    const perAgentInstructions = m.perAgentInstructions && Object.values(m.perAgentInstructions).some((x) => x.trim()) ? m.perAgentInstructions : undefined;
    const { session } = await this.d.orch.startSession({
      title: m.title,
      prompt: {
        raw: m.prompt,
        resolved: plan.resolved.text,
        variables: plan.vars,
        unresolved: plan.resolved.unresolved,
        sharedInstructions: m.sharedInstructions?.trim() || undefined,
        perAgentInstructions,
      },
      contextText: plan.built.text,
      context: plan.built.manifest as ContextManifest,
      contextMode: m.contextMode,
      mode: m.mode,
      agents: m.agents.map((a) => ({ providerId: a.providerId, model: a.model || s.providers.models[a.providerId] || undefined })),
      workspace: ws,
      gitBaseCommit: base,
      gitBranch: branch,
      worktrees,
    });
    this.currentSessionId = session.id;
    this.d.post({ type: 'session', session });
    this.d.post({ type: 'navigate', page: 'compare' });
    if (m.workflow) {
      const done = new Promise<void>((resolve) => {
        const sub = this.d.orch.onEvent((e) => {
          if (e.type === 'session' && e.session.id === session.id && !this.d.orch.isRunning(session.id)) {
            sub.dispose();
            resolve();
          }
        });
      });
      void done.then(async () => {
        const ids = m.agents.map((a) => a.providerId);
        const rubric = s.evaluation.defaultRubric;
        try {
          await this.dispatch({
            type: 'workflow',
            sessionId: session.id,
            reviewers: ids,
            judges: s.evaluation.judges.length ? s.evaluation.judges : ids.slice(0, 1),
            synthesizer: ids[0]!,
            rubric,
            blind: s.evaluation.blind,
          });
        } catch (e) {
          this.toast('error', (e as Error).message);
        }
      });
    }
  }

  /** Disclosure before a follow-up step sends earlier answers to other agents. */
  private async confirmDispatch(sessionId: string, providers: string[], what: string): Promise<boolean> {
    const s = await this.d.orch.loadSession(sessionId);
    const original = new Set(s?.runs.map((r) => r.providerId));
    const newcomers = providers.filter((p) => !original.has(p));
    const lines = [what, '', `Goes to: ${providers.map((p) => PROVIDER_PARTY[p] ?? p).join('; ')}.`];
    if (newcomers.length) lines.push('', `Note: ${newcomers.join(', ')} did not receive your prompt before. Your source code in the answers will be shared with it.`);
    return this.d.host.confirm({ message: 'Send results to these agents?', detail: lines.join('\n'), ok: 'Send' });
  }

  // ---------- sessions ----------

  private async openSession(id: string): Promise<void> {
    const s = await this.d.orch.loadSession(id);
    if (!s) return this.toast('error', 'Session not found.');
    this.currentSessionId = id;
    this.d.post({ type: 'session', session: s });
    this.d.post({ type: 'navigate', page: 'compare' });
  }

  private async deleteSession(id: string): Promise<void> {
    if (this.d.orch.isRunning(id)) return this.toast('warn', 'Cancel the running agents before deleting this session.');
    const s = await this.d.store.load(id);
    if (
      !(await this.d.host.confirm({
        message: `Delete "${s?.title ?? id}"?`,
        detail: 'Responses, reviews and logs of this session are removed from disk. Exported copies and Git worktrees are not touched.',
        ok: 'Delete',
      }))
    )
      return;
    await this.d.store.delete(id);
    this.d.orch.forgetSession(id);
    if (this.currentSessionId === id) this.currentSessionId = undefined;
    this.afterSessionsChange();
    this.d.post({ type: 'sessions', sessions: await this.d.store.list() });
  }

  private async export(id: string, formats: ('markdown' | 'json' | 'html')[]): Promise<void> {
    const s = await this.d.orch.loadSession(id);
    if (!s) return;
    const ok = await this.d.host.confirm({
      message: `Export "${s.title}"?`,
      detail: `The export contains your prompt, the agents' answers (which may quote file content), scores and the context manifest. The composed prompt sent to each agent, including attached file bodies, is left out. Secret-looking values are replaced with [REDACTED]. Raw CLI logs are ${this.d.getSettings().export.includeRawLogs ? 'INCLUDED (redacted)' : 'left out'}. Check the result before sharing it.`,
      ok: 'Export',
    });
    if (!ok) return;
    const out = path.join(this.d.storageRoot, 'exports');
    const r = await exportSession(s, out, {
      formats,
      includeRawLogs: this.d.getSettings().export.includeRawLogs,
      readArtifact: async (rel) => fs.readFile(this.d.store.artifactPath(id, rel), 'utf8').catch(() => undefined),
    });
    this.d.host.notify('info', `Exported ${r.files.length} file(s) to ${r.dir}`, { label: 'Reveal', run: () => void this.d.host.revealInOs(r.dir) });
  }

  private async openArtifact(sessionId: string, runId: string, kind: string): Promise<void> {
    const run = await this.findRun(sessionId, runId);
    if (!run) return this.toast('error', 'Run not found.');
    const h = this.d.host;
    switch (kind) {
      case 'response':
        return h.openText(`${run.providerId} response.md`, run.text, 'markdown');
      case 'prompt':
        return h.openText(`${run.providerId} dispatched prompt.md`, run.dispatched?.text ?? '(not dispatched)', 'markdown');
      case 'command':
        return h.openText(
          `${run.providerId} command.txt`,
          [run.commandLine ?? '', `cwd: ${run.cwd ?? ''}`, `exit code: ${run.exitCode ?? 'n/a'}`, '', run.stderrTail ? 'stderr (tail):\n' + run.stderrTail : ''].join('\n'),
        );
      case 'raw': {
        if (!run.rawLogFile) return this.toast('info', 'No raw log was stored for this run.');
        const text = await fs.readFile(this.d.store.artifactPath(sessionId, run.rawLogFile), 'utf8').catch(() => '');
        return h.openText(`${run.providerId} raw output.log`, redactSecrets(text).text);
      }
      case 'diff': {
        const f = run.implementation?.diffFile;
        if (!f) return this.toast('info', 'No diff was collected for this run.');
        return h.openFile(f);
      }
    }
  }

  // ---------- worktrees ----------

  private async inspectWorktrees(): Promise<void> {
    const ws = this.d.host.workspace();
    const repo = ws ? await inspectRepo(ws.root) : undefined;
    const sessions = await this.d.store.list();
    const rows: unknown[] = [];
    for (const s of sessions.filter((x) => x.mode === 'implement').slice(0, 30)) {
      const full = await this.d.orch.loadSession(s.id);
      for (const r of full?.runs ?? [])
        if (r.worktree) rows.push({ sessionId: s.id, title: s.title, runId: r.runId, providerId: r.providerId, status: r.status, worktree: r.worktree, implementation: r.implementation });
    }
    this.d.post({ type: 'repo', repo: { info: repo, rows } });
  }

  private async cleanupWorktree(sessionId: string, runId: string): Promise<void> {
    const run = await this.findRun(sessionId, runId);
    const ws = this.d.host.workspace();
    if (!run?.worktree || !ws) return;
    const repo = await inspectRepo(ws.root);
    if (!repo.root) return this.toast('error', 'This workspace is not a Git repository.');
    if (
      !(await this.d.host.confirm({
        message: `Remove the worktree of ${run.providerId}?`,
        detail: `${run.worktree.path}\nBranch ${run.worktree.branch} is deleted only if it has no unmerged work.`,
        ok: 'Remove',
      }))
    )
      return;
    let r = await removeWorktree(repo.root, run.worktree, false);
    if (!r.removed && r.reason === 'dirty') {
      const ok = await this.d.host.confirm({
        message: 'This worktree has uncommitted changes. Remove it anyway?',
        detail: `${r.dirtyFiles?.length ?? 0} changed file(s) would be lost. Save the diff first if you want to keep them.\n${(r.dirtyFiles ?? []).slice(0, 10).join('\n')}`,
        ok: 'Discard changes and remove',
      });
      if (!ok) return;
      r = await removeWorktree(repo.root, run.worktree, true);
    }
    if (r.removed) this.toast('info', `Worktree removed.${r.note ? ' ' + r.note : ''}`);
    else this.toast('error', r.message);
    return this.inspectWorktrees();
  }

  // ---------- settings ----------

  private async updateSetting(key: string, value: unknown): Promise<void> {
    const v = SETTING_VALIDATORS[key];
    if (!v) return;
    const parsed = v.safeParse(value);
    if (!parsed.success) return this.toast('error', `Invalid value for ${key}.`);
    if (key === 'evaluation.defaultRubric') {
      const r = validateRubric(parsed.data as never);
      if (!r.ok) return this.toast('error', r.errors.join(' '));
    }
    if (SECURITY_KEYS.has(key)) {
      const ok = await this.d.host.confirm({
        message: `Change security setting "${key}" to ${JSON.stringify(parsed.data)}?`,
        detail: 'This changes what the extension allows agents to do or what is shared.',
        ok: 'Change',
      });
      if (!ok) return;
    }
    await this.d.host.updateSetting(key, parsed.data);
    this.d.post({ type: 'settings', settings: this.d.getSettings() });
    await this.d.registry.refresh();
    this.d.post({ type: 'providers', providers: this.d.registry.getCached() });
  }
}
