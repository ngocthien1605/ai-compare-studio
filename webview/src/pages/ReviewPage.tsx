import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../ctx';
import { send } from '../vscode';
import { aggregate, DEFAULT_RUBRIC as DEFAULT } from '../../../src/core/ranking';
import type { RubricCriterion } from '../../../src/core/types';
import { Markdown } from '../components/Markdown';
import { STATUS_LABEL } from '../util';

export function ReviewPage() {
  const { state: s, dispatch } = useApp();
  const session = s.session;
  const usable = s.providers.filter((p) => p.enabled && p.installed && (p.health.state === 'ready' || p.health.state === 'unverified'));
  const [judges, setJudges] = useState<string[]>([]);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [synth, setSynth] = useState('');
  const [blind, setBlind] = useState(true);
  const rubric = s.rubric.length ? s.rubric : DEFAULT;
  const total = rubric.reduce((a, c) => a + (Number.isFinite(c.weight) ? c.weight : 0), 0);
  const rubricOk = total === 100 && rubric.every((c) => c.name.trim() && /^[A-Za-z0-9_-]{1,40}$/.test(c.id));

  useEffect(() => {
    if (judges.length === 0 && usable.length) setJudges([usable[0]!.id]);
    if (reviewers.length === 0 && usable.length) setReviewers(usable.map((p) => p.id));
    if (!synth && usable.length) setSynth(usable[0]!.id);
  }, [usable.length]);

  const answers = useMemo(() => (session ? session.runs.filter((r) => (r.role === 'response' || r.role === 'implementation') && r.status === 'COMPLETED') : []), [session]);
  const ranked = useMemo(() => (session ? aggregate(session.judgements, session.runs) : []), [session]);
  const reviews = session?.runs.filter((r) => r.role === 'review') ?? [];
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const setRubric = (r: RubricCriterion[]) => dispatch({ type: 'set', patch: { rubric: r } });
  const can = !!session && answers.length >= 2;

  const doJudge = () => session && send({ type: 'judge', sessionId: session.id, judges, rubric, blind });
  const doReview = () => session && send({ type: 'crossReview', sessionId: session.id, reviewers, strategy: 'all-to-all' });
  useEffect(() => {
    if (!s.command || !can) return;
    if (s.command.name === 'judge' && rubricOk && judges.length) doJudge();
    if (s.command.name === 'crossReview' && reviewers.length) doReview();
  }, [s.command?.n]);

  if (!session) {
    return (
      <div className="empty">
        <p>There is no session open. Run a comparison first, or open one from the Sessions page.</p>
        <button onClick={() => dispatch({ type: 'set', patch: { page: 'sessions' } })}>Open Sessions</button>
      </div>
    );
  }
  const name = (id: string) => s.providers.find((p) => p.id === id)?.displayName ?? id;
  const maxScore = 10;

  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Review: {session.title}</h2>
        <span className="muted small">{answers.length} completed answer(s)</span>
      </div>
      {!can && <div className="alert warn">At least two completed answers are needed to compare them. Currently {answers.length}.</div>}

      <section className="card pad stack" aria-label="Choose agents">
        <h3>Agents for each step</h3>
        <div className="grid2">
          <div>
            <strong>Judges</strong>
            <div className="agentpick">
              {usable.map((p) => (
                <label key={p.id}>
                  <input type="checkbox" checked={judges.includes(p.id)} onChange={() => toggle(judges, setJudges, p.id)} /> {p.displayName}
                </label>
              ))}
            </div>
            <p className="muted small">A judge is left out of its own answers when at least two other answers remain. If it cannot be left out, the result is marked.</p>
          </div>
          <div>
            <strong>Cross reviewers</strong>
            <div className="agentpick">
              {usable.map((p) => (
                <label key={p.id}>
                  <input type="checkbox" checked={reviewers.includes(p.id)} onChange={() => toggle(reviewers, setReviewers, p.id)} /> {p.displayName}
                </label>
              ))}
            </div>
            <p className="muted small">Each reviewer reviews the other agents' answers (not its own).</p>
          </div>
          <div>
            <strong>Consolidating agent</strong>
            <div className="row">
              <select value={synth} onChange={(e) => setSynth(e.target.value)} aria-label="Consolidating agent">
                {usable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="alert warn small">
          Judging, reviewing and consolidating send your prompt and the agents' answers (which may contain your source code) to the chosen agents. You are asked to confirm before anything is sent.
        </div>
      </section>

      <section className="card pad stack" aria-label="Rubric">
        <div className="row">
          <h3 className="grow">Rubric</h3>
          <span className={`badge ${total === 100 ? 'ok' : 'bad'}`} role="status">
            Weights total {total} / 100
          </span>
          <button onClick={() => setRubric(DEFAULT)}>Reset</button>
        </div>
        <table className="data">
          <thead>
            <tr>
              <th>Id</th>
              <th>Criterion</th>
              <th>Weight</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rubric.map((c, i) => (
              <tr key={i}>
                <td>
                  <input type="text" value={c.id} aria-label="Criterion id" style={{ width: 130 }} onChange={(e) => setRubric(rubric.map((x, k) => (k === i ? { ...x, id: e.target.value } : x)))} />
                </td>
                <td>
                  <input type="text" value={c.name} aria-label="Criterion name" onChange={(e) => setRubric(rubric.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={c.weight}
                    aria-label={`Weight of ${c.name}`}
                    style={{ width: 70 }}
                    onChange={(e) => setRubric(rubric.map((x, k) => (k === i ? { ...x, weight: Number(e.target.value) } : x)))}
                  />
                </td>
                <td>
                  <button onClick={() => setRubric(rubric.filter((_, k) => k !== i))} disabled={rubric.length <= 1} aria-label={`Remove ${c.name}`}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <button onClick={() => setRubric([...rubric, { id: `criterion${rubric.length + 1}`, name: 'New criterion', weight: 0 }])}>Add criterion</button>
          <button onClick={() => send({ type: 'updateSetting', key: 'evaluation.defaultRubric', value: rubric })} disabled={!rubricOk}>
            Save as default
          </button>
          <label>
            <input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} /> Blind: hide agent names from the judge and shuffle the order
          </label>
        </div>
        <p className="muted small">The judge only gives scores per criterion. The extension computes the weighted total itself, so a judge cannot change the weights or invent a total.</p>
      </section>

      <div className="row card pad" role="toolbar" aria-label="Review actions">
        <button className="primary" disabled={!can || !rubricOk || !judges.length || !!s.busy} onClick={doJudge}>
          Run AI Judge
        </button>
        <button disabled={!can || !reviewers.length || !!s.busy} onClick={doReview}>
          Run Cross Review
        </button>
        <button disabled={!can || !synth || !!s.busy} onClick={() => send({ type: 'synthesize', sessionId: session.id, providerId: synth })}>
          Consolidate
        </button>
        <button
          disabled={!can || !rubricOk || !judges.length || !reviewers.length || !synth || !!s.busy}
          onClick={() => send({ type: 'workflow', sessionId: session.id, reviewers, judges, synthesizer: synth, rubric, blind })}
          title="Cross review, then AI judge, then consolidation, then your approval"
        >
          Run workflow
        </button>
        <button onClick={() => send({ type: 'exportSession', sessionId: session.id, formats: ['markdown', 'json', 'html'] })}>Export</button>
        {s.busy && (
          <span className="muted">
            <span className="spinner" aria-hidden="true" /> {s.busy}
          </span>
        )}
      </div>

      {session.workflow && (
        <section className="card pad" aria-label="Workflow">
          <h3>Workflow steps</h3>
          <ol className="plain">
            {session.workflow.steps.map((st) => (
              <li key={st.id}>
                <strong>{st.kind}</strong>: {st.status}
                {st.detail ? <span className="muted"> — {st.detail}</span> : null}
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="card pad stack" aria-label="Ranking">
        <h3>Scores</h3>
        {ranked.length === 0 ? (
          <p className="muted">No judge result yet.</p>
        ) : (
          <>
            <table className="data">
              <caption className="sr-only">Mean weighted score per agent, out of 10</caption>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Agent</th>
                  <th>Mean score</th>
                  <th>Chart</th>
                  <th>Judges</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => (
                  <tr key={r.runId}>
                    <td>{i + 1}</td>
                    <td>{name(r.providerId)}</td>
                    <td>
                      <strong>{r.meanScore.toFixed(2)}</strong> / 10
                    </td>
                    <td>
                      <div className="barwrap" aria-hidden="true">
                        <div className="bar" style={{ width: `${(r.meanScore / maxScore) * 100}%` }} />
                      </div>
                    </td>
                    <td>{r.scores.map((x) => `${name(x.judge)} ${x.score.toFixed(2)}`).join(', ')}</td>
                    <td>{r.disagreement ? <span className="badge warn">Judges disagree (spread {r.spread})</span> : r.scores.length < 2 ? <span className="muted small">single judge</span> : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">Scores are a judge model's opinion, not a measurement. Treat them as one input and read the reasoning below.</p>
          </>
        )}
        {session.judgements.map((j) => (
          <details key={j.id}>
            <summary>
              Judge: {name(j.judgeProviderId)} · {j.blind ? 'blind' : 'names visible'} · {j.evaluations.length} evaluation(s){j.parseError ? ' · problems' : ''}
            </summary>
            {j.parseError && <div className="alert warn">{j.parseError}</div>}
            {j.evaluations.map((e) => {
              const run = session.runs.find((r) => r.runId === j.labelToRunId[e.candidateId]);
              return (
                <div key={e.candidateId} className="card pad" style={{ margin: '6px 0' }}>
                  <strong>{name(run?.providerId ?? '?')}</strong> <span className="muted small">(shown to the judge as "{e.candidateId}")</span> — {e.weightedScore.toFixed(2)} / 10
                  <table className="data">
                    <tbody>
                      {j.rubric.map((c) => (
                        <tr key={c.id}>
                          <td>
                            {c.name} ({c.weight}%)
                          </td>
                          <td>{e.criterionScores[c.id]} / 10</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(
                    [
                      ['Strengths', e.strengths],
                      ['Weaknesses', e.weaknesses],
                      ['Factual errors', e.factualErrors],
                      ['Security risks', e.securityRisks],
                      ['Missing requirements', e.missingRequirements],
                      ['Evidence', e.supportingEvidence],
                      ['Uncertainties', e.uncertainties],
                    ] as [string, string[]][]
                  )
                    .filter(([, v]) => v.length)
                    .map(([k, v]) => (
                      <div key={k}>
                        <strong>{k}</strong>
                        <ul className="plain">
                          {v.map((x, i) => (
                            <li key={i}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  {e.recommendation && (
                    <p>
                      <strong>Recommendation:</strong> {e.recommendation}
                    </p>
                  )}
                </div>
              );
            })}
          </details>
        ))}
      </section>

      <section className="card pad stack" aria-label="Cross reviews">
        <h3>Cross reviews</h3>
        {reviews.length === 0 ? (
          <p className="muted">No cross review yet.</p>
        ) : (
          reviews.map((r) => {
            const target = session.runs.find((x) => x.runId === r.targetRunIds?.[0]);
            return (
              <details key={r.runId} open={reviews.length <= 2}>
                <summary>
                  {name(r.providerId)} reviewed {name(target?.providerId ?? '?')} · {STATUS_LABEL[r.status]}
                </summary>
                {r.error && <div className="alert">{r.error}</div>}
                <Markdown text={r.text} />
              </details>
            );
          })
        )}
      </section>

      <section className="card pad stack" aria-label="Consolidated answer">
        <h3>Consolidated answer</h3>
        {session.consolidated ? (
          <>
            <p className="muted small">
              {session.consolidated.note} Made by {name(session.consolidated.providerId)} from {session.consolidated.sourceRunIds.length} answer(s). Check it against the originals before relying on
              it.
            </p>
            <Markdown text={session.consolidated.text} />
            <div className="row">
              <button onClick={() => send({ type: 'copy', text: session.consolidated!.text })}>Copy</button>
              <button onClick={() => send({ type: 'openArtifact', sessionId: session.id, runId: session.consolidated!.runId, kind: 'response' })}>Open in editor</button>
            </div>
          </>
        ) : (
          <p className="muted">Nothing consolidated yet.</p>
        )}
      </section>
    </div>
  );
}
