import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { redactSecrets } from '../infrastructure/security/redact';
import type { Logger } from '../infrastructure/logging/logger';
import { nullLogger } from '../infrastructure/logging/logger';
import type { ProviderRegistry } from '../providers/registry';
import { UnsupportedError, type ExecInput, type ExecutionHandle, type ProviderAdapter } from '../providers/base';
import { newId, sha256 } from './hash';
import { composePrompt } from './prompt';
import type { SessionStore } from './sessions';
import { assertTransition, canTransition, isTerminal } from './stateMachine';
import type {
  AccessLevel,
  AgentEvent,
  AgentSelection,
  ContextManifest,
  ContextMode,
  ExecMode,
  ImplementationResult,
  PromptSnapshot,
  RunRecord,
  RunRole,
  RunStatus,
  Session,
  WorktreeRef,
} from './types';

export interface OrchestratorConfig {
  maxParallel: number;
  timeoutSeconds: number;
  globalTimeoutSeconds: number;
  retryMaxAttempts: number;
  securityPolicy: 'strict' | 'standard';
  allowUnrestricted: boolean;
  persistProviderSessions: boolean;
  implementTools?: string[];
}

export interface SecurityQuestion {
  providerId: string;
  displayName: string;
  problems: string[];
}

export interface OrchestratorDeps {
  registry: ProviderRegistry;
  store: SessionStore;
  getConfig: () => OrchestratorConfig;
  /** Empty folder used as working directory for explicit-context runs. */
  scratchDir: string;
  logger?: Logger;
  /** Called under the "standard" policy when a provider cannot enforce a boundary. Return true to continue. */
  confirmSecurity?: (q: SecurityQuestion) => Promise<boolean>;
  /** Implementation mode: gather diff and verification after the agent finished. */
  collectImplementation?: (run: RunRecord, worktree: WorktreeRef, session: Session) => Promise<ImplementationResult>;
}

export type OrchestratorEvent = { type: 'session'; session: Session } | { type: 'run'; sessionId: string; runId: string; patch: Partial<RunRecord>; textDelta?: string };

export interface StartInput {
  title?: string;
  prompt: Omit<PromptSnapshot, 'hash' | 'createdAt'> & { hash?: string; createdAt?: string };
  contextText?: string;
  context?: ContextManifest;
  contextMode: ContextMode;
  mode: ExecMode;
  agents: AgentSelection[];
  workspace: { id: string; name: string; root: string };
  gitBaseCommit?: string;
  gitBranch?: string;
  /** Implementation mode: one worktree per provider. */
  worktrees?: Record<string, WorktreeRef>;
}

export interface ExtraRunSpec {
  providerId: string;
  role: RunRole;
  promptText: string;
  model?: string;
  targetRunIds?: string[];
  /** Defaults to no-tools. */
  access?: AccessLevel;
  cwd?: string;
  resumeSessionId?: string;
  replayed?: boolean;
  continuationOf?: string;
  worktree?: WorktreeRef;
  transformations?: string[];
}

interface Slot {
  run: RunRecord;
  spec: ExtraRunSpec & { access: AccessLevel; cwd: string };
}

class Semaphore {
  private waiters: (() => void)[] = [];
  private active = 0;
  constructor(private readonly max: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
  }
  release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }
}

const RAW_LOG_CAP = 5 * 1024 * 1024;

export class Orchestrator {
  private readonly listeners = new Set<(e: OrchestratorEvent) => void>();
  private readonly live = new Map<string, { handle?: ExecutionHandle; cancelled?: 'cancel' | 'timeout'; session: Session }>();
  private readonly sessions = new Map<string, Session>();
  private readonly evictions = new Map<string, number>();
  private readonly logger: Logger;

  constructor(private readonly deps: OrchestratorDeps) {
    this.logger = deps.logger ?? nullLogger;
  }

  onEvent(fn: (e: OrchestratorEvent) => void): { dispose(): void } {
    this.listeners.add(fn);
    return { dispose: () => void this.listeners.delete(fn) };
  }
  private emit(e: OrchestratorEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch (err) {
        this.logger.error('listener failed', err);
      }
    }
  }

  /** In-memory copy of a session (the live object while it runs). */
  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }
  async loadSession(id: string): Promise<Session | undefined> {
    const cached = this.sessions.get(id);
    if (cached) return cached;
    const epoch = this.evictions.get(id) ?? 0;
    const loaded = await this.deps.store.load(id);
    if (!loaded || (this.evictions.get(id) ?? 0) !== epoch) return undefined;
    const winner = this.sessions.get(id) ?? loaded;
    this.sessions.set(id, winner);
    return winner;
  }
  forgetSession(id: string): void {
    this.sessions.delete(id);
    this.evictions.set(id, (this.evictions.get(id) ?? 0) + 1);
  }
  isRunning(sessionId?: string): boolean {
    for (const v of this.live.values()) if (!sessionId || v.session.id === sessionId) return true;
    return false;
  }

  // ---------- starting ----------

  async startSession(input: StartInput): Promise<{ session: Session; done: Promise<Session> }> {
    const cfg = this.deps.getConfig();
    const now = new Date().toISOString();
    const prompt: PromptSnapshot = Object.freeze({
      ...input.prompt,
      hash: input.prompt.hash ?? sha256(input.prompt.resolved),
      createdAt: input.prompt.createdAt ?? now,
    });
    const session: Session = {
      schema: 1,
      id: newId(),
      title: input.title?.trim() || deriveTitle(input.prompt.raw),
      createdAt: now,
      updatedAt: now,
      workspaceId: input.workspace.id,
      workspaceName: input.workspace.name,
      gitBaseCommit: input.gitBaseCommit,
      gitBranch: input.gitBranch,
      mode: input.mode,
      contextMode: input.contextMode,
      prompt,
      context: input.context,
      agents: input.agents,
      settings: {
        timeoutSeconds: cfg.timeoutSeconds,
        globalTimeoutSeconds: cfg.globalTimeoutSeconds,
        maxParallel: cfg.maxParallel,
        retryMaxAttempts: cfg.retryMaxAttempts,
        securityPolicy: cfg.securityPolicy,
      },
      runs: [],
      judgements: [],
      errors: [],
    };
    this.sessions.set(session.id, session);

    const access: AccessLevel = input.mode === 'implement' ? 'workspace-write' : input.contextMode === 'workspace' ? 'read-only' : 'no-tools';
    const specs: ExtraRunSpec[] = input.agents.map((a) => {
      const wt = input.worktrees?.[a.providerId];
      const composed = composePrompt({
        userPrompt: prompt.resolved,
        contextText: input.contextText,
        sharedInstructions: prompt.sharedInstructions,
        agentInstructions: prompt.perAgentInstructions?.[a.providerId],
      });
      return {
        providerId: a.providerId,
        role: input.mode === 'implement' ? 'implementation' : 'response',
        promptText: composed.text,
        model: a.model,
        access,
        cwd: wt ? wt.path : access === 'no-tools' ? this.deps.scratchDir : input.workspace.root,
        worktree: wt,
        transformations: composed.transformations,
      };
    });
    const slots = specs.map((s) => this.addRun(session, s));
    await this.deps.store.save(session);
    this.emit({ type: 'session', session });
    const done = this.dispatch(session, slots).then(() => session);
    return { session, done };
  }

  /** Run extra agents (review, judge, synthesis, follow-up) inside an existing session. Resolves when all finished. */
  async runBatch(sessionId: string, specs: ExtraRunSpec[]): Promise<RunRecord[]> {
    const session = await this.loadSession(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found.`);
    const slots = specs.map((s) => this.addRun(session, s));
    await this.deps.store.save(session);
    this.emit({ type: 'session', session });
    await this.dispatch(session, slots);
    return slots.map((s) => s.run);
  }

  /** Start a batch but return immediately with the queued records. */
  async queueBatch(sessionId: string, specs: ExtraRunSpec[]): Promise<{ runs: RunRecord[]; done: Promise<void> }> {
    const session = await this.loadSession(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found.`);
    const slots = specs.map((s) => this.addRun(session, s));
    await this.deps.store.save(session);
    this.emit({ type: 'session', session });
    return { runs: slots.map((s) => s.run), done: this.dispatch(session, slots) };
  }

  private addRun(session: Session, spec: ExtraRunSpec): Slot {
    const access = spec.access ?? 'no-tools';
    const run: RunRecord = {
      runId: newId(),
      providerId: spec.providerId,
      role: spec.role,
      status: 'IDLE',
      attempt: 1,
      requestedModel: spec.model,
      text: '',
      tools: [],
      warnings: [],
      queuedAt: new Date().toISOString(),
      targetRunIds: spec.targetRunIds,
      worktree: spec.worktree,
      access,
      cwd: spec.cwd ?? this.deps.scratchDir,
      replayed: spec.replayed,
      continuationOf: spec.continuationOf,
    };
    session.runs.push(run);
    this.setStatus(session, run, 'QUEUED');
    return { run, spec: { ...spec, access, cwd: run.cwd! } };
  }

  // ---------- control ----------

  async cancelRun(sessionId: string, runId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    const run = session?.runs.find((r) => r.runId === runId);
    if (!session || !run) return;
    const live = this.live.get(runId);
    if (live) {
      live.cancelled = 'cancel';
      await live.handle?.cancel('cancel');
    } else if (run.status === 'QUEUED' || run.status === 'IDLE') {
      this.finish(session, run, 'CANCELLED', 'Cancelled before it started.');
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    await Promise.all(session.runs.filter((r) => !isTerminal(r.status)).map((r) => this.cancelRun(sessionId, r.runId)));
  }

  async cancelAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.cancelSession(id)));
  }

  /** Re-run runs of a finished session. Implementation runs are never retried automatically or by this call. */
  async retry(sessionId: string, which: 'failed' | string[]): Promise<RunRecord[]> {
    const session = await this.loadSession(sessionId);
    if (!session) throw new Error('Session not found.');
    const retryable = (r: RunRecord) => isTerminal(r.status) && r.status !== 'COMPLETED' && r.role !== 'implementation';
    const targets = session.runs.filter((r) => (which === 'failed' ? retryable(r) : which.includes(r.runId) && isTerminal(r.status) && r.role !== 'implementation'));
    const slots: Slot[] = [];
    for (const run of targets) {
      const spec = specFromRecord(run, this.deps.scratchDir);
      run.attempt += 1;
      run.warnings.push(`Attempt ${run.attempt - 1} ended as ${run.status}${run.error ? ': ' + run.error : ''}`);
      Object.assign(run, { text: '', tools: [], error: undefined, exitCode: undefined, endedAt: undefined, startedAt: undefined, usage: undefined, stderrTail: undefined });
      run.status = 'IDLE';
      this.setStatus(session, run, 'QUEUED');
      slots.push({ run, spec });
    }
    if (!slots.length) return [];
    await this.deps.store.save(session);
    this.emit({ type: 'session', session });
    await this.dispatch(session, slots);
    return slots.map((s) => s.run);
  }

  // ---------- dispatch ----------

  private async dispatch(session: Session, slots: Slot[]): Promise<void> {
    const cfg = this.deps.getConfig();
    const sem = new Semaphore(Math.max(1, cfg.maxParallel));
    let globalTimedOut = false;
    const globalTimer = setTimeout(() => {
      globalTimedOut = true;
      for (const s of slots) {
        const live = this.live.get(s.run.runId);
        if (live) {
          live.cancelled = 'timeout';
          void live.handle?.cancel('timeout');
        } else if (s.run.status === 'QUEUED') this.finish(session, s.run, 'TIMED_OUT', 'Global timeout reached before this agent started.');
      }
    }, cfg.globalTimeoutSeconds * 1000);
    globalTimer.unref?.();
    try {
      await Promise.all(
        slots.map(async (slot) => {
          await sem.acquire();
          try {
            if (slot.run.status !== 'QUEUED' || globalTimedOut) return; // cancelled while waiting
            await this.runOne(session, slot, cfg);
          } catch (e) {
            this.logger.error(`run ${slot.run.runId} crashed`, e);
            if (!isTerminal(slot.run.status)) this.finish(session, slot.run, 'FAILED', `Internal error: ${(e as Error).message}`);
          } finally {
            sem.release();
          }
        }),
      );
    } finally {
      clearTimeout(globalTimer);
      await this.deps.store.save(session).catch((e) => this.logger.error('save failed', e));
      this.emit({ type: 'session', session });
    }
  }

  private async runOne(session: Session, slot: Slot, cfg: OrchestratorConfig): Promise<void> {
    const { run, spec } = slot;
    const registry = this.deps.registry;
    const adapter = registry.get(spec.providerId);
    this.setStatus(session, run, 'STARTING');
    run.startedAt = new Date().toISOString();
    if (!adapter) return this.finish(session, run, 'FAILED', `Unknown provider "${spec.providerId}".`);

    let launch = registry.launchFor(adapter.id);
    if (!launch) {
      await registry.refresh(adapter.id);
      launch = registry.launchFor(adapter.id);
    }
    if (!launch) return this.finish(session, run, 'FAILED', `${adapter.displayName} is not installed or not on PATH. ${adapter.installHint}`);

    // Security: block when the provider cannot enforce the requested boundary.
    const problems = securityProblems(adapter, spec.access, cfg.allowUnrestricted);
    if (problems.hard.length) return this.finish(session, run, 'FAILED', `Blocked: ${problems.hard.join(' ')}`);
    if (problems.soft.length) {
      if (cfg.securityPolicy === 'strict') return this.finish(session, run, 'FAILED', `Blocked by the strict security policy: ${problems.soft.join(' ')}`);
      const ok = (await this.deps.confirmSecurity?.({ providerId: adapter.id, displayName: adapter.displayName, problems: problems.soft })) ?? false;
      if (!ok) return this.finish(session, run, 'FAILED', `Not started: you declined the security warning. ${problems.soft.join(' ')}`);
      run.warnings.push(...problems.soft.map((p) => `Continued after warning: ${p}`));
    }

    const input: ExecInput = {
      prompt: spec.promptText,
      cwd: spec.cwd,
      access: spec.access,
      model: spec.model,
      resumeSessionId: spec.resumeSessionId,
      persistSession: cfg.persistProviderSessions,
      allowUnrestricted: cfg.allowUnrestricted,
      allowedTools: cfg.implementTools,
    };
    let promptFile: string | undefined;
    try {
      if ((adapter as { config?: { inputMode?: string } }).config?.inputMode === 'file') {
        promptFile = path.join(this.deps.store.artifactPath(session.id, 'runs'), `${run.runId}.prompt.md`);
        await fs.mkdir(path.dirname(promptFile), { recursive: true });
        await fs.writeFile(promptFile, spec.promptText, 'utf8');
        input.promptFilePath = promptFile;
      }
      await fs.mkdir(spec.cwd, { recursive: true });
      const request = adapter.buildExecutionRequest(input);
      const dispatchedTransforms = [...(spec.transformations ?? []), ...request.transformations];
      run.dispatched = { text: spec.promptText, hash: sha256(spec.promptText), chars: spec.promptText.length, transformations: dispatchedTransforms };
      run.commandLine = redactSecrets([launch.command, ...launch.prefixArgs.map(baseName), ...request.displayArgs].join(' ')).text;
      run.security = request.security;
      run.cwd = spec.cwd;
      run.model = spec.model;
      run.providerVersion = registry.getCached().find((s) => s.id === adapter.id)?.version;

      this.live.set(run.runId, { session });
      const raw: string[] = [];
      let rawBytes = 0;
      let sawError: string | undefined;
      const seenTools = new Map<string, number>();
      const events: AgentEvent[] = [];
      const hooks = {
        onEvent: (e: AgentEvent) => {
          events.push(e);
          this.applyEvent(session, run, e, seenTools, (m) => (sawError = m));
        },
        onRawStdout: (c: string) => {
          if (rawBytes < RAW_LOG_CAP) {
            raw.push(c);
            rawBytes += c.length;
          }
        },
      };
      const handle = adapter.execute(launch, input, request, hooks);
      const entry = this.live.get(run.runId)!;
      entry.handle = handle;
      this.setStatus(session, run, 'RUNNING');
      // A cancel that arrived between STARTING and spawn.
      if (entry.cancelled) void handle.cancel(entry.cancelled);
      const timer = setTimeout(() => {
        entry.cancelled ??= 'timeout';
        void handle.cancel('timeout');
      }, cfg.timeoutSeconds * 1000);
      timer.unref?.();
      const result = await handle.done;
      clearTimeout(timer);
      run.exitCode = result.exitCode;
      run.stderrTail = redactSecrets(result.stderr.slice(-4000)).text || undefined;
      const stdoutTail = raw.join('').slice(-4000);
      await this.writeRawLog(session, run, raw.join(''), result.stderr);

      const usage = adapter.getUsageMetrics(events);
      if (usage) run.usage = usage;
      run.resumable = cfg.persistProviderSessions && !!run.providerSessionId && adapter.getCapabilities().resume;
      const stopped = entry.cancelled;
      this.live.delete(run.runId);

      if (stopped === 'cancel') return this.finish(session, run, 'CANCELLED', 'Cancelled by you.');
      if (stopped === 'timeout') return this.finish(session, run, 'TIMED_OUT', `Stopped after the time limit (${cfg.timeoutSeconds}s per agent, ${cfg.globalTimeoutSeconds}s per run).`);
      if (result.spawnError) return this.finish(session, run, 'FAILED', `Could not start ${adapter.displayName}: ${result.spawnError}`);
      if (result.exitCode !== 0 || sawError) {
        const cls = adapter.classifyFailure(stdoutTail, result.stderr, result.exitCode);
        const msg = cls?.message ?? sawError ?? (firstLine(result.stderr) || `${adapter.displayName} exited with code ${result.exitCode}.`);
        if (cls?.kind === 'auth') {
          run.warnings.push('Authentication problem: see the Agents page.');
          this.deps.registry.noteAuth(run.providerId, 'failed');
        }
        const retriable = run.role !== 'implementation' && cls?.kind !== 'auth' && !run.text && run.attempt <= cfg.retryMaxAttempts && !spec.resumeSessionId;
        if (retriable) {
          run.warnings.push(`Attempt ${run.attempt} failed (${msg}); retrying.`);
          run.attempt += 1;
          Object.assign(run, { text: '', tools: [], error: undefined });
          this.setStatus(session, run, 'QUEUED');
          this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { status: 'QUEUED', attempt: run.attempt, text: '', tools: [], warnings: run.warnings } });
          return this.runOne(session, slot, cfg);
        }
        return this.finish(session, run, 'FAILED', msg);
      }
      if (!run.text.trim()) run.warnings.push('The agent finished without any response text.');
      if (run.role === 'implementation' && run.worktree && this.deps.collectImplementation) {
        try {
          run.implementation = await this.deps.collectImplementation(run, run.worktree, session);
        } catch (e) {
          run.warnings.push(`Could not collect implementation results: ${(e as Error).message}`);
        }
      }
      if (run.text.trim()) this.deps.registry.noteAuth(run.providerId, 'ok');
      return this.finish(session, run, 'COMPLETED');
    } catch (e) {
      this.live.delete(run.runId);
      const msg = e instanceof UnsupportedError ? e.message : (e as Error).message;
      return this.finish(session, run, 'FAILED', msg);
    }
  }

  private applyEvent(session: Session, run: RunRecord, e: AgentEvent, seenTools: Map<string, number>, onError: (m: string) => void): void {
    switch (e.kind) {
      case 'session':
        if (e.sessionId) run.providerSessionId = e.sessionId;
        if (e.model) run.model = e.model;
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { providerSessionId: run.providerSessionId, model: run.model } });
        break;
      case 'text-delta':
        run.text += e.text;
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: {}, textDelta: e.text });
        break;
      case 'text-block': {
        const sep = run.text ? '\n\n' : '';
        run.text += sep + e.text;
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: {}, textDelta: sep + e.text });
        break;
      }
      case 'text-final':
        if (!run.text) {
          run.text = e.text;
          this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { text: run.text } });
        }
        break;
      case 'tool': {
        const idx = seenTools.get(e.id);
        if (idx === undefined) {
          seenTools.set(e.id, run.tools.length);
          run.tools.push({ id: e.id, name: e.name, status: e.status, summary: e.summary ? redactSecrets(e.summary).text : undefined });
        } else {
          const t = run.tools[idx]!;
          t.status = e.status;
          if (e.name) t.name = e.name;
          if (e.summary) t.summary = redactSecrets(e.summary).text;
        }
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { tools: run.tools } });
        break;
      }
      case 'usage':
        run.usage = e.usage;
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { usage: e.usage } });
        break;
      case 'warning':
        if (run.warnings.length < 20) run.warnings.push(e.message);
        this.emit({ type: 'run', sessionId: session.id, runId: run.runId, patch: { warnings: run.warnings } });
        break;
      case 'error':
        onError(e.message);
        break;
      case 'done':
        break;
    }
  }

  private setStatus(session: Session, run: RunRecord, to: RunStatus, silent = false): void {
    if (run.status !== to) assertTransition(run.status, to);
    run.status = to;
    if (!silent)
      this.emit({
        type: 'run',
        sessionId: session.id,
        runId: run.runId,
        patch: { status: to, startedAt: run.startedAt, queuedAt: run.queuedAt, attempt: run.attempt, providerSessionId: run.providerSessionId },
      });
  }

  private finish(session: Session, run: RunRecord, to: RunStatus, error?: string): void {
    if (isTerminal(run.status)) return;
    this.live.delete(run.runId);
    // A run that never started is moved through STARTING so that every step is a valid transition.
    if (!canTransition(run.status, to)) {
      if (run.status === 'IDLE') run.status = 'QUEUED';
      if (run.status === 'QUEUED') run.status = 'STARTING';
    }
    assertTransition(run.status, to);
    run.status = to;
    run.endedAt = new Date().toISOString();
    if (error) run.error = error;
    this.deps.registry.recordRun(run.providerId, session.id, to);
    this.emit({
      type: 'run',
      sessionId: session.id,
      runId: run.runId,
      patch: {
        status: to,
        endedAt: run.endedAt,
        error: run.error,
        exitCode: run.exitCode,
        usage: run.usage,
        warnings: run.warnings,
        implementation: run.implementation,
        tools: run.tools,
        text: run.text,
        stderrTail: run.stderrTail,
        commandLine: run.commandLine,
        dispatched: run.dispatched,
        security: run.security,
        model: run.model,
        providerVersion: run.providerVersion,
        providerSessionId: run.providerSessionId,
        cwd: run.cwd,
      },
    });
    void this.deps.store.save(session).catch((e) => this.logger.error('save failed', e));
  }

  private async writeRawLog(session: Session, run: RunRecord, stdout: string, stderr: string): Promise<void> {
    try {
      const body = redactSecrets(stdout).text + (stderr ? '\n--- stderr ---\n' + redactSecrets(stderr).text : '');
      const file = `raw/${run.runId}.log`;
      await this.deps.store.writeArtifact(session.id, file, body);
      run.rawLogFile = file;
    } catch (e) {
      this.logger.warn(`could not write raw log: ${(e as Error).message}`);
    }
  }
}

function baseName(p: string): string {
  return path.basename(p);
}
function firstLine(s: string): string {
  return (
    s
      .split('\n')
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 300) ?? ''
  );
}

export function deriveTitle(prompt: string): string {
  const line = prompt.split('\n').find((l) => l.trim()) ?? 'Untitled comparison';
  const t = line.replace(/^#+\s*/, '').trim();
  return t.length > 70 ? t.slice(0, 67) + '…' : t;
}

/** Rebuild a run spec from a stored record (used by retry, also after a restart). */
export function specFromRecord(run: RunRecord, scratchDir: string): ExtraRunSpec & { access: AccessLevel; cwd: string } {
  return {
    providerId: run.providerId,
    role: run.role,
    promptText: run.dispatched?.text ?? '',
    model: run.requestedModel,
    targetRunIds: run.targetRunIds,
    access: run.access ?? 'no-tools',
    cwd: run.cwd ?? scratchDir,
    worktree: run.worktree,
    transformations: run.dispatched?.transformations.filter((t) => !t.includes('Prompt sent') && !t.includes('passed with -p') && !t.includes('Short message')),
    replayed: run.replayed,
    continuationOf: run.continuationOf,
  };
}

/** What the CLI can and cannot enforce for the requested access level. hard = never allowed, soft = needs policy decision. */
export function securityProblems(adapter: ProviderAdapter, access: AccessLevel, allowUnrestricted: boolean): { hard: string[]; soft: string[] } {
  const cap = adapter.getCapabilities();
  const hard: string[] = [];
  const soft: string[] = [];
  const name = adapter.displayName;
  if (access === 'workspace-write') {
    if (cap.workspaceWrite === 'none') {
      if (!allowUnrestricted) hard.push(`${name} cannot limit what it writes, so it runs only after you enable aiCompareStudio.security.allowUnrestrictedAgents.`);
      else soft.push(`${name} has no enforced write boundary; it runs with your user rights inside the worktree.`);
    }
  } else {
    // no-tools and read-only both need "writes blocked".
    if (cap.readOnly === 'none') soft.push(`${name} cannot guarantee a read-only run.`);
  }
  return { hard, soft };
}
