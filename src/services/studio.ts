import * as path from 'node:path';
import type { Orchestrator, ExtraRunSpec } from '../core/orchestrator';
import type { SessionStore } from '../core/sessions';
import type { ProviderRegistry } from '../providers/registry';
import {
  aggregate,
  buildJudgePrompt,
  buildReviewPrompt,
  buildSynthesisPrompt,
  candidatesForJudge,
  labelCandidates,
  parseJudgeOutput,
  rankingSummary,
  validateRubric,
  type Candidate,
} from '../core/evaluation';
import { planReviews, type ReviewPair, type ReviewStrategy } from '../core/reviews';
import { newId } from '../core/hash';
import type { Consolidation, JudgeResult, RubricCriterion, RunRecord, Session, WorkflowRunState } from '../core/types';

export interface JudgeOptions {
  judges: string[];
  rubric: RubricCriterion[];
  blind: boolean;
  excludeSelf?: boolean;
  seed?: number;
}

export interface ReviewOptions {
  reviewers: string[];
  strategy: ReviewStrategy;
  custom?: ReviewPair[];
  blind?: boolean;
}

export const WORKFLOW_ID = 'analyze-review-judge-consolidate';

export class StudioService {
  constructor(
    private readonly orch: Orchestrator,
    private readonly store: SessionStore,
    private readonly registry: ProviderRegistry,
  ) {}

  private async session(id: string): Promise<Session> {
    const s = await this.orch.loadSession(id);
    if (!s) throw new Error('Session not found.');
    return s;
  }

  /** The latest completed answer of each provider. Earlier attempts and follow-ups do not count twice. */
  completedResponses(session: Session): RunRecord[] {
    const latest = new Map<string, RunRecord>();
    for (const r of session.runs) if ((r.role === 'response' || r.role === 'implementation') && r.status === 'COMPLETED' && r.text.trim()) latest.set(r.providerId, r);
    return [...latest.values()];
  }

  private async persist(s: Session): Promise<void> {
    await this.store.save(s);
  }

  // ---------- AI judge ----------

  async runJudge(sessionId: string, o: JudgeOptions): Promise<JudgeResult[]> {
    const session = await this.session(sessionId);
    const v = validateRubric(o.rubric);
    if (!v.ok) throw new Error(`Rubric is invalid: ${v.errors.join(' ')}`);
    const responses = this.completedResponses(session);
    if (responses.length < 2) throw new Error('The judge needs at least two completed answers to compare.');
    if (!o.judges.length) throw new Error('Choose at least one judge.');
    const verified: Record<string, string> = {};
    for (const r of responses) {
      const ver = r.implementation?.verify;
      if (ver) verified[r.runId] = `build/test command "${ver.command.join(' ')}" exited with code ${ver.exitCode}; ${r.implementation!.changedFiles.length} file(s) changed`;
    }
    const all = labelCandidates(responses, { blind: o.blind, seed: o.seed, verified });
    const plans = o.judges.map((judge) => {
      const sel = candidatesForJudge(all, judge, o.excludeSelf ?? true);
      const { text } = buildJudgePrompt({ task: session.prompt.resolved, candidates: sel.candidates, rubric: o.rubric });
      return { judge, ...sel, text };
    });
    const specs: ExtraRunSpec[] = plans.map((p) => ({
      providerId: p.judge,
      role: 'judge',
      promptText: p.text,
      targetRunIds: p.candidates.map((c) => c.runId),
      access: 'no-tools',
      transformations: ['Judge prompt built by the extension (candidates fenced as untrusted data).'],
    }));
    const runs = await this.orch.runBatch(sessionId, specs);
    const results: JudgeResult[] = runs.map((run, i) => {
      const p = plans[i]!;
      const labels = p.candidates.map((c) => c.label);
      const base = {
        id: newId(),
        judgeProviderId: p.judge,
        judgeRunId: run.runId,
        blind: o.blind,
        order: labels,
        labelToRunId: Object.fromEntries(p.candidates.map((c) => [c.label, c.runId])),
        rubric: o.rubric,
        createdAt: new Date().toISOString(),
      };
      if (run.status !== 'COMPLETED') return { ...base, evaluations: [], parseError: `The judge run ended as ${run.status}${run.error ? ': ' + run.error : ''}.` };
      const parsed = parseJudgeOutput(run.text, o.rubric, labels);
      const note = p.selfIncluded ? ` Note: ${p.judge} also judged its own answer because fewer than two other answers existed.` : '';
      return { ...base, evaluations: parsed.evaluations, parseError: parsed.error ? parsed.error + note : note || undefined };
    });
    session.judgements.push(...results);
    await this.persist(session);
    return results;
  }

  // ---------- cross review ----------

  async runCrossReview(sessionId: string, o: ReviewOptions): Promise<RunRecord[]> {
    const session = await this.session(sessionId);
    const responses = this.completedResponses(session);
    if (responses.length < 2) throw new Error('Cross review needs at least two completed answers.');
    const pairs = planReviews(responses, o.reviewers, o.strategy, o.custom);
    if (!pairs.length) throw new Error('No reviewer/answer pair to run. A reviewer does not review its own answer.');
    const specs: ExtraRunSpec[] = pairs.map((p) => {
      const target = responses.find((r) => r.runId === p.targetRunId)!;
      const label = o.blind ? 'Answer' : `Answer from ${target.providerId}`;
      return {
        providerId: p.reviewerProviderId,
        role: 'review',
        promptText: buildReviewPrompt({ task: session.prompt.resolved, target: { label, text: target.text } }),
        targetRunIds: [target.runId],
        access: 'no-tools',
        transformations: ['Review prompt built by the extension (the answer is fenced as untrusted data).'],
      };
    });
    return this.orch.runBatch(sessionId, specs);
  }

  // ---------- consolidation ----------

  async synthesize(sessionId: string, providerId: string): Promise<Consolidation> {
    const session = await this.session(sessionId);
    const responses = this.completedResponses(session);
    if (!responses.length) throw new Error('There is nothing to consolidate yet.');
    const cands: Candidate[] = responses.map((r, i) => ({ label: String.fromCharCode(65 + i), runId: r.runId, providerId: r.providerId, text: r.text }));
    const labelOf = (runId?: string) => cands.find((c) => c.runId === runId)?.label ?? '?';
    const reviews = session.runs.filter((r) => r.role === 'review' && r.status === 'COMPLETED').map((r) => ({ reviewer: `${r.providerId}`, targetLabel: labelOf(r.targetRunIds?.[0]), text: r.text }));
    const ranked = session.judgements.length ? aggregate(session.judgements, session.runs) : [];
    const summary = ranked.length ? rankingSummary(ranked.map((r) => ({ ...r, providerId: cands.find((c) => c.runId === r.runId)?.label ?? r.providerId }))) : undefined;
    const text = buildSynthesisPrompt({ task: session.prompt.resolved, candidates: cands, reviews, rankingSummary: summary });
    const [run] = await this.orch.runBatch(sessionId, [
      { providerId, role: 'synthesis', promptText: text, targetRunIds: responses.map((r) => r.runId), access: 'no-tools', transformations: ['Consolidation prompt built by the extension.'] },
    ]);
    if (!run || run.status !== 'COMPLETED') throw new Error(`Consolidation failed: ${run?.error ?? 'no result'}`);
    const c: Consolidation = {
      runId: run.runId,
      providerId,
      text: run.text,
      sourceRunIds: responses.map((r) => r.runId),
      createdAt: new Date().toISOString(),
      note: 'Written by an AI agent from the answers above. Agreement between agents is not proof of correctness; check the open points yourself.',
    };
    session.consolidated = c;
    await this.persist(session);
    return c;
  }

  // ---------- follow-up ----------

  async continueRun(sessionId: string, runId: string, followUp: string): Promise<RunRecord> {
    const session = await this.session(sessionId);
    const run = session.runs.find((r) => r.runId === runId);
    if (!run) throw new Error('Run not found.');
    const adapter = this.registry.get(run.providerId);
    if (!adapter) throw new Error('Provider not found.');
    let spec: ExtraRunSpec;
    if (run.resumable && run.providerSessionId) {
      spec = {
        providerId: run.providerId,
        role: run.role === 'implementation' ? 'implementation' : 'response',
        promptText: followUp,
        access: run.access ?? 'no-tools',
        cwd: run.cwd,
        model: run.requestedModel,
        resumeSessionId: run.providerSessionId,
        worktree: run.worktree,
        continuationOf: run.runId,
        transformations: ['Follow-up sent into the provider session.'],
      };
    } else {
      const replay = [
        `Earlier in this conversation you were given this task:\n\n${run.dispatched?.text ?? session.prompt.resolved}`,
        `Your previous answer was:\n\n${run.text}`,
        `New message from the user:\n\n${followUp}`,
      ].join('\n\n---\n\n');
      spec = {
        providerId: run.providerId,
        role: run.role === 'implementation' ? 'implementation' : 'response',
        promptText: replay,
        access: run.access ?? 'no-tools',
        cwd: run.cwd,
        model: run.requestedModel,
        worktree: run.worktree,
        replayed: true,
        continuationOf: run.runId,
        transformations: ['Earlier task and answer replayed because the provider session is not resumable.'],
      };
    }
    const [next] = await this.orch.runBatch(sessionId, [spec]);
    return next!;
  }

  // ---------- predefined workflow ----------

  /**
   * Parallel analysis (already done) -> independent review -> AI judge -> consolidation -> human approval.
   * Every step is optional and failures are recorded, not thrown, so one broken agent does not lose the rest.
   */
  async runWorkflow(
    sessionId: string,
    o: { reviewers: string[]; judges: string[]; synthesizer: string; rubric: RubricCriterion[]; blind: boolean; approve: (summary: string) => Promise<boolean> },
    onProgress?: (w: WorkflowRunState) => void,
  ): Promise<WorkflowRunState> {
    const session = await this.session(sessionId);
    const state: WorkflowRunState = {
      workflowId: WORKFLOW_ID,
      steps: [
        { id: 'analysis', kind: 'parallel-analysis', status: 'done', detail: `${this.completedResponses(session).length} answer(s) collected` },
        { id: 'review', kind: 'cross-review', status: 'pending' },
        { id: 'judge', kind: 'judge', status: 'pending' },
        { id: 'consolidate', kind: 'consolidate', status: 'pending' },
        { id: 'approval', kind: 'human-approval', status: 'pending' },
      ],
    };
    session.workflow = state;
    const tick = async (id: string, status: WorkflowRunState['steps'][number]['status'], detail?: string) => {
      const step = state.steps.find((s) => s.id === id)!;
      step.status = status;
      if (detail) step.detail = detail;
      await this.persist(session);
      onProgress?.(state);
    };
    const attempt = async (id: string, fn: () => Promise<string | undefined>) => {
      await tick(id, 'running');
      try {
        await tick(id, 'done', await fn());
      } catch (e) {
        await tick(id, 'failed', (e as Error).message);
      }
    };
    await attempt('review', async () => {
      const r = await this.runCrossReview(sessionId, { reviewers: o.reviewers, strategy: 'all-to-all', blind: o.blind });
      return `${r.filter((x) => x.status === 'COMPLETED').length}/${r.length} reviews completed`;
    });
    await attempt('judge', async () => {
      const r = await this.runJudge(sessionId, { judges: o.judges, rubric: o.rubric, blind: o.blind });
      return `${r.filter((x) => !x.parseError).length}/${r.length} judge result(s) valid`;
    });
    await attempt('consolidate', async () => {
      await this.synthesize(sessionId, o.synthesizer);
      return 'Consolidated answer written';
    });
    await tick('approval', 'waiting');
    const summary = state.steps.map((s) => `${s.kind}: ${s.status}${s.detail ? ' (' + s.detail + ')' : ''}`).join('\n');
    const ok = await o.approve(summary);
    await tick('approval', ok ? 'done' : 'skipped', ok ? 'Approved by you' : 'Not approved');
    return state;
  }
}

export function sessionWorkspaceName(root: string): string {
  return path.basename(root);
}
