import { useEffect } from 'react';
import { useApp } from '../ctx';
import { send } from '../vscode';
import type { ImplementationResult, RunStatus, WorktreeRef } from '../../../src/core/types';
import { STATUS_LABEL, statusTone } from '../util';

interface Row {
  sessionId: string;
  title: string;
  runId: string;
  providerId: string;
  status: RunStatus;
  worktree: WorktreeRef;
  implementation?: ImplementationResult;
}

export function WorktreesPage() {
  const { state: s, dispatch } = useApp();
  useEffect(() => {
    send({ type: 'wtInspect' });
  }, []);
  const rows = (s.repo?.rows ?? []) as Row[];
  const info = s.repo?.info;
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Worktrees</h2>
        <button onClick={() => send({ type: 'wtInspect' })}>Refresh</button>
      </div>
      <div className="card pad stack">
        <p>
          In <strong>implementation mode</strong> each agent gets its own Git worktree: a separate folder and branch created from the same base commit. Agents edit only their own folder, so your
          working copy and the other agents are not affected. Nothing is merged, pushed or deleted automatically. You compare the diffs, then merge by hand (or discard).
        </p>
        <p className="muted small">A worktree isolates files only. Agents can still use your machine, network, databases and credentials.</p>
        {info ? (
          <dl className="kv">
            <dt>Git repository</dt>
            <dd>{info.isRepo ? 'yes' : 'no'}</dd>
            {info.branch && (
              <>
                <dt>Branch</dt>
                <dd>{info.branch}</dd>
              </>
            )}
            {info.head && (
              <>
                <dt>HEAD</dt>
                <dd>
                  <code>{info.head.slice(0, 12)}</code>
                </dd>
              </>
            )}
            <dt>Uncommitted files</dt>
            <dd>{info.dirtyFiles.length}</dd>
          </dl>
        ) : (
          <p className="muted">Checking the repository…</p>
        )}
        {info?.warnings.map((w, i) => (
          <div key={i} className="alert warn">
            {w}
          </div>
        ))}
        <div className="row">
          <button className="primary" onClick={() => dispatch({ type: 'set', patch: { page: 'compare', mode: 'implement' } })} disabled={!info?.isRepo}>
            Start an implementation comparison
          </button>
          {!info?.isRepo && <span className="muted small">Needs a Git repository with at least one commit.</span>}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty">No worktrees recorded yet.</div>
      ) : (
        <table className="data">
          <thead>
            <tr>
              <th>Session</th>
              <th>Agent</th>
              <th>Status</th>
              <th>Branch</th>
              <th>Changes</th>
              <th>Verification</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.runId}>
                <td>
                  <button className="link" onClick={() => send({ type: 'openSession', sessionId: r.sessionId })}>
                    {r.title}
                  </button>
                </td>
                <td>{r.providerId}</td>
                <td>
                  <span className={`badge ${statusTone(r.status)}`}>{STATUS_LABEL[r.status]}</span>
                </td>
                <td>
                  <code>{r.worktree.branch}</code>
                  <div className="muted small" title={r.worktree.path}>
                    {r.worktree.path}
                  </div>
                </td>
                <td>
                  {r.implementation ? (
                    <>
                      <div>{r.implementation.changedFiles.length} file(s)</div>
                      <pre className="small" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                        {r.implementation.diffStat}
                      </pre>
                    </>
                  ) : (
                    <span className="muted">not collected</span>
                  )}
                </td>
                <td>
                  {r.implementation?.verify ? (
                    <span className={`badge ${r.implementation.verify.exitCode === 0 ? 'ok' : 'bad'}`}>
                      exit {String(r.implementation.verify.exitCode)} · {r.implementation.verify.command.join(' ')}
                    </span>
                  ) : (
                    <span className="muted small">none configured</span>
                  )}
                </td>
                <td>
                  <span className="row">
                    <button onClick={() => send({ type: 'openArtifact', sessionId: r.sessionId, runId: r.runId, kind: 'diff' })} disabled={!r.implementation?.diffFile}>
                      Diff
                    </button>
                    <button onClick={() => send({ type: 'wtOpen', sessionId: r.sessionId, runId: r.runId })}>Open folder</button>
                    <button className="danger" onClick={() => send({ type: 'wtCleanup', sessionId: r.sessionId, runId: r.runId })}>
                      Remove…
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
