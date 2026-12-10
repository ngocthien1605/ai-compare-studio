export type ReviewStrategy = 'all-to-all' | 'custom';

export interface ReviewPair {
  reviewerProviderId: string;
  targetRunId: string;
}

/** Decide who reviews what. A reviewer never reviews its own answer. */
export function planReviews(responses: { runId: string; providerId: string }[], reviewers: string[], strategy: ReviewStrategy, custom?: ReviewPair[]): ReviewPair[] {
  if (strategy === 'custom') {
    const known = new Set(responses.map((r) => r.runId));
    return (custom ?? []).filter((p) => known.has(p.targetRunId) && responses.find((r) => r.runId === p.targetRunId)?.providerId !== p.reviewerProviderId);
  }
  const pairs: ReviewPair[] = [];
  for (const reviewer of reviewers) {
    for (const r of responses) if (r.providerId !== reviewer) pairs.push({ reviewerProviderId: reviewer, targetRunId: r.runId });
  }
  return pairs;
}
