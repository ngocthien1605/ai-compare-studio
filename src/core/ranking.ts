import type { JudgeResult, RubricCriterion, RunRecord } from './types';

export const DEFAULT_RUBRIC: RubricCriterion[] = [
  { id: 'accuracy', name: 'Technical accuracy', weight: 30 },
  { id: 'security', name: 'Security and compliance', weight: 25 },
  { id: 'completeness', name: 'Completeness', weight: 20 },
  { id: 'feasibility', name: 'Implementation feasibility', weight: 15 },
  { id: 'maintainability', name: 'Maintainability', weight: 10 },
];

function round(n: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

export interface RankedCandidate {
  runId: string;
  providerId: string;
  scores: { judge: string; score: number }[];
  meanScore: number;
  spread: number;
  /** true when judges differ by 2 or more points */
  disagreement: boolean;
}

export function aggregate(judgements: JudgeResult[], runs: RunRecord[]): RankedCandidate[] {
  const byRun = new Map<string, { judge: string; score: number }[]>();
  for (const j of judgements) {
    for (const e of j.evaluations) {
      const runId = j.labelToRunId[e.candidateId];
      if (!runId) continue;
      const list = byRun.get(runId) ?? [];
      list.push({ judge: j.judgeProviderId, score: e.weightedScore });
      byRun.set(runId, list);
    }
  }
  const ranked: RankedCandidate[] = [];
  for (const [runId, scores] of byRun) {
    const values = scores.map((s) => s.score);
    const mean = round(values.reduce((a, b) => a + b, 0) / values.length);
    const spread = round(Math.max(...values) - Math.min(...values));
    ranked.push({ runId, providerId: runs.find((r) => r.runId === runId)?.providerId ?? '?', scores, meanScore: mean, spread, disagreement: values.length > 1 && spread >= 2 });
  }
  return ranked.sort((a, b) => b.meanScore - a.meanScore);
}

export function rankingSummary(ranked: RankedCandidate[]): string {
  return ranked.map((r, i) => `${i + 1}. ${r.providerId}: ${r.meanScore}/10 (${r.scores.length} judge(s)${r.disagreement ? ', judges disagree' : ''})`).join('\n');
}
