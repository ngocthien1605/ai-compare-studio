import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../ctx';
import { send } from '../vscode';
import { STATUS_LABEL, statusTone, timeAgo } from '../util';

export function SessionsPage() {
  const { state: s } = useApp();
  // The list is only pushed when something is renamed or deleted, so ask for a fresh one whenever this page opens.
  useEffect(() => send({ type: 'listSessions' }), []);
  const [q, setQ] = useState('');
  const [prov, setProv] = useState('');
  const [mode, setMode] = useState('');
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const providers = useMemo(() => [...new Set(s.sessions.flatMap((x) => x.agents))].sort(), [s.sessions]);
  const list = s.sessions.filter((x) => (!q || (x.title + ' ' + x.promptPreview).toLowerCase().includes(q.toLowerCase())) && (!prov || x.agents.includes(prov)) && (!mode || x.mode === mode));
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Sessions</h2>
        <input type="text" placeholder="Search title or prompt" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search sessions" />
        <select value={prov} onChange={(e) => setProv(e.target.value)} aria-label="Filter by agent">
          <option value="">All agents</option>
          {providers.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Filter by mode">
          <option value="">All modes</option>
          <option value="compare">Compare</option>
          <option value="implement">Implement</option>
        </select>
        <button onClick={() => send({ type: 'listSessions' })}>Refresh</button>
      </div>
      {list.length === 0 ? (
        <div className="empty">No sessions match. Sessions are stored on this computer only.</div>
      ) : (
        <table className="data">
          <thead>
            <tr>
              <th>Title</th>
              <th>Agents</th>
              <th>Mode</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.id}>
                <td>
                  {editing?.id === x.id ? (
                    <span className="row">
                      <input
                        type="text"
                        value={editing.title}
                        aria-label="New title"
                        autoFocus
                        onChange={(e) => setEditing({ id: x.id, title: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && editing.title.trim()) {
                            send({ type: 'renameSession', sessionId: x.id, title: editing.title.trim() });
                            setEditing(null);
                          }
                          if (e.key === 'Escape') setEditing(null);
                        }}
                      />
                      <button
                        onClick={() => {
                          if (editing.title.trim()) send({ type: 'renameSession', sessionId: x.id, title: editing.title.trim() });
                          setEditing(null);
                        }}
                      >
                        Save
                      </button>
                    </span>
                  ) : (
                    <button className="link" onClick={() => send({ type: 'openSession', sessionId: x.id })}>
                      {x.title}
                    </button>
                  )}
                  <div className="muted small">{x.promptPreview.slice(0, 120)}</div>
                </td>
                <td>
                  {Object.entries(x.statuses).map(([p, st]) => (
                    <span key={p} className={`badge ${statusTone(st)}`} style={{ marginRight: 4 }} title={STATUS_LABEL[st]}>
                      {p}: {STATUS_LABEL[st]}
                    </span>
                  ))}
                  {x.interrupted && <span className="badge warn">interrupted</span>}
                </td>
                <td>{x.mode}</td>
                <td title={x.createdAt}>{timeAgo(x.createdAt)}</td>
                <td>
                  <span className="row">
                    <button onClick={() => send({ type: 'openSession', sessionId: x.id })}>Open</button>
                    <button onClick={() => send({ type: 'rerunSession', sessionId: x.id })} title="Load the prompt into the Compare page">
                      Rerun
                    </button>
                    <button onClick={() => setEditing({ id: x.id, title: x.title })}>Rename</button>
                    <button onClick={() => send({ type: 'duplicateSession', sessionId: x.id })}>Duplicate</button>
                    <button onClick={() => send({ type: 'exportSession', sessionId: x.id, formats: ['markdown', 'json', 'html'] })}>Export</button>
                    <button className="danger" onClick={() => send({ type: 'deleteSession', sessionId: x.id })}>
                      Delete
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
