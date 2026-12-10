import { useEffect, useRef, useState } from 'react';
import type { ProviderStatus, RunRecord, Session } from '../../../src/core/types';
import { send } from '../vscode';
import { Markdown } from './Markdown';
import { elapsed, fmtDuration, fmtNum, shortHash, statusTone, STATUS_LABEL } from '../util';
import { isActive } from '../state';

interface Props {
  run: RunRecord;
  session: Session;
  provider?: ProviderStatus;
  others: RunRecord[];
  now: number;
  onScroll?: (el: HTMLDivElement) => void;
  registerBody?: (id: string, el: HTMLDivElement | null) => void;
  style?: React.CSSProperties;
}

export function AgentPanel({ run, session, provider, others, now, onScroll, registerBody, style }: Props) {
  const [full, setFull] = useState(false);
  const [follow, setFollow] = useState('');
  const [showFollow, setShowFollow] = useState(false);
  const [raw, setRaw] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const active = isActive(run);
  const name = provider?.displayName ?? run.providerId;
  const ms = elapsed(run, now);
  const tone = statusTone(run.status);
  const pinned = useRef(true);

  useEffect(() => {
    registerBody?.(run.runId, bodyRef.current);
    return () => registerBody?.(run.runId, null);
  }, [run.runId, registerBody]);

  // Keep the newest text in view while streaming, unless the reader scrolled up.
  useEffect(() => {
    const el = bodyRef.current;
    if (el && active && pinned.current) el.scrollTop = el.scrollHeight;
  }, [run.text, active]);

  const toolsActive = run.tools.filter((t) => t.status === 'started').length;
  const act = (kind: 'response' | 'raw' | 'prompt' | 'command' | 'diff') => send({ type: 'openArtifact', sessionId: session.id, runId: run.runId, kind });

  return (
    <section className={`agent ${full ? 'full' : ''}`} style={style} aria-label={`${name} response`} data-testid={`agent-${run.providerId}`}>
      <header>
        <div className="row">
          <strong className="grow">{name}</strong>
          <span className={`badge ${tone}`} role="status">
            {active && <span className="spinner" aria-hidden="true" />} {STATUS_LABEL[run.status]}
            {run.attempt > 1 ? ` (attempt ${run.attempt})` : ''}
          </span>
          <button onClick={() => setFull((f) => !f)} title={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}>
            {full ? 'Close' : 'Full screen'}
          </button>
        </div>
      </header>
      <div className="meta">
        <span title="Model reported by the CLI">Model: {run.model ?? run.requestedModel ?? 'CLI default'}</span>
        <span>Role: {run.role}</span>
        {run.startedAt && <span>Started {new Date(run.startedAt).toLocaleTimeString()}</span>}
        {ms !== undefined && <span>Time: {fmtDuration(ms)}</span>}
        {run.usage?.totalTokens !== undefined && (
          <span title={`input ${fmtNum(run.usage.inputTokens)}, output ${fmtNum(run.usage.outputTokens)}, cached ${fmtNum(run.usage.cachedTokens)}`}>Tokens: {fmtNum(run.usage.totalTokens)}</span>
        )}
        {run.usage?.costUsd !== undefined && <span title={run.usage.costNote}>Cost*: ${run.usage.costUsd.toFixed(4)}</span>}
        {run.replayed && <span title="The earlier answer was sent again because the provider session cannot be resumed.">replayed context</span>}
        {run.security && <span title={[...run.security.enforced.map((x) => '✔ ' + x), ...run.security.notEnforced.map((x) => '✖ ' + x)].join('\n')}>Access: {run.security.access}</span>}
      </div>
      {provider && provider.auth.state === 'unauthenticated' && (
        <div className="alert warn" role="alert">
          {provider.loginHint}
        </div>
      )}
      {run.tools.length > 0 && (
        <div className="tools" aria-label="Tool activity">
          <details>
            <summary>
              Tool activity: {run.tools.length} call(s){toolsActive ? `, ${toolsActive} running` : ''}
            </summary>
            <ul className="plain">
              {run.tools.map((t) => (
                <li key={t.id}>
                  {t.status === 'failed' ? '✖' : t.status === 'completed' ? '✔' : '…'} <code>{t.name || 'tool'}</code> {t.summary ? <span className="muted">{t.summary}</span> : null}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      <div
        className="body"
        ref={bodyRef}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          onScroll?.(el);
        }}
      >
        {run.error && (
          <div className="alert" role="alert">
            {run.error}
          </div>
        )}
        {run.warnings.slice(0, 4).map((w, i) => (
          <div className="alert warn" key={i}>
            {w}
          </div>
        ))}
        {run.text ? (
          raw ? (
            <pre style={{ whiteSpace: 'pre-wrap' }}>{run.text}</pre>
          ) : (
            <Markdown text={run.text} />
          )
        ) : (
          <p className="muted">{active ? 'Waiting for the first output…' : run.error ? '' : 'No response text.'}</p>
        )}
        {run.dispatched && (
          <p className="muted small">
            Prompt sent: {run.dispatched.chars.toLocaleString()} chars, hash {shortHash(run.dispatched.hash)}
            {run.dispatched.transformations.length ? ` · ${run.dispatched.transformations.join(' ')}` : ' · unchanged'}
          </p>
        )}
      </div>
      {showFollow && (
        <div className="pad">
          <textarea rows={3} value={follow} onChange={(e) => setFollow(e.target.value)} placeholder="Follow-up message" aria-label="Follow-up message" />
          <div className="row">
            <button
              className="primary"
              disabled={!follow.trim()}
              onClick={() => {
                send({ type: 'continue', sessionId: session.id, runId: run.runId, text: follow });
                setFollow('');
                setShowFollow(false);
              }}
            >
              Send follow-up
            </button>
            <span className="muted small">{run.resumable ? 'Continues the provider session.' : 'The earlier task and answer are sent again with your message (this CLI session is not kept).'}</span>
          </div>
        </div>
      )}
      <footer>
        <button onClick={() => send({ type: 'copy', text: run.text })} disabled={!run.text}>
          Copy
        </button>
        {active ? (
          <button className="danger" onClick={() => send({ type: 'cancel', sessionId: session.id, runId: run.runId })}>
            Cancel
          </button>
        ) : run.role !== 'implementation' ? (
          <button onClick={() => send({ type: 'retry', sessionId: session.id, runIds: [run.runId] })}>Retry</button>
        ) : null}
        <button onClick={() => setRaw((r) => !r)} aria-pressed={raw} title="Toggle between rendered Markdown and plain text">
          {raw ? 'Rendered' : 'Plain'}
        </button>
        <button onClick={() => act('response')} disabled={!run.text}>
          Open in editor
        </button>
        <button onClick={() => send({ type: 'saveResponse', sessionId: session.id, runId: run.runId })} disabled={!run.text}>
          Save
        </button>
        <button onClick={() => act('raw')} disabled={!run.rawLogFile}>
          Raw output
        </button>
        <button onClick={() => act('command')}>Logs</button>
        <button onClick={() => act('prompt')} disabled={!run.dispatched}>
          Sent prompt
        </button>
        <button onClick={() => setShowFollow((v) => !v)} disabled={active || !run.text}>
          Continue
        </button>
        <button onClick={() => send({ type: 'duplicateSession', sessionId: session.id })} title="Copy this session's prompt and settings into a new session">
          New session
        </button>
        {others.length > 0 && (
          <>
            <select
              aria-label="Review with another agent"
              value=""
              onChange={(e) => {
                if (e.target.value)
                  send({ type: 'crossReview', sessionId: session.id, reviewers: [e.target.value], strategy: 'custom', custom: [{ reviewerProviderId: e.target.value, targetRunId: run.runId }] });
              }}
            >
              <option value="">Review with…</option>
              {Array.from(new Set(others.map((o) => o.providerId))).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              aria-label="Compare with another response"
              value=""
              onChange={(e) => {
                if (e.target.value) send({ type: 'diffRuns', sessionId: session.id, runIdA: run.runId, runIdB: e.target.value });
              }}
            >
              <option value="">Compare with…</option>
              {others.map((o) => (
                <option key={o.runId} value={o.runId}>
                  {o.providerId}
                </option>
              ))}
            </select>
          </>
        )}
        {run.implementation && (
          <button onClick={() => act('diff')} disabled={!run.implementation.diffFile}>
            Open diff
          </button>
        )}
      </footer>
    </section>
  );
}
