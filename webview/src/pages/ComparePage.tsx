import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../ctx';
import { send } from '../vscode';
import { ResponseGrid, latestAnswers } from '../components/ResponseGrid';
import { fmtNum, shortHash, STATUS_LABEL, statusTone } from '../util';
import { isActive } from '../state';
import type { ProviderStatus } from '../../../src/core/types';

function dot(p: ProviderStatus): string {
  return p.health.state === 'ready' ? 'ok' : p.health.state === 'missing' || p.health.state === 'disabled' ? '' : 'warn';
}

/** Choose a model from the list the CLI itself reports, leave it on the CLI default, or type any other model name. */
function ModelPicker({ p, value, onChange }: { p: ProviderStatus; value: string; onChange: (v: string) => void }) {
  const list = p.models.list;
  const [other, setOther] = useState(false);
  const label = `Model for ${p.displayName}`;
  const free = <input type="text" aria-label={`${label} (type a name)`} placeholder={p.defaultModel ?? 'model name'} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 130 }} />;
  if (!list.length) return free; // the CLI cannot list models: plain text, empty = CLI default
  const custom = other || (value !== '' && !list.includes(value));
  return (
    <span className="row" style={{ gap: 4 }} title={p.models.note}>
      <select
        aria-label={label}
        value={custom ? '__other' : value}
        onChange={(e) => {
          if (e.target.value === '__other') setOther(true);
          else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
        style={{ maxWidth: 190 }}
      >
        <option value="">{p.defaultModel ? `Settings default (${p.defaultModel})` : 'CLI default'}</option>
        {list.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
        <option value="__other">Other…</option>
      </select>
      {custom && free}
    </span>
  );
}

export function ComparePage() {
  const { state: s, dispatch } = useApp();
  const set = (patch: Partial<typeof s>) => dispatch({ type: 'set', patch });
  const [previewOpen, setPreviewOpen] = useState(false);
  const [workflow, setWorkflow] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const running = !!s.session && s.session.runs.some(isActive);
  const enabledProviders = s.providers.filter((p) => p.enabled);
  const placeholders = useMemo(() => [...s.prompt.matchAll(/\{\{\s*([A-Za-z][\w:.-]*)\s*\}\}/g)].map((m) => m[1]!), [s.prompt]);

  // Debounced preview of exactly what will be sent.
  useEffect(() => {
    if (!s.prompt.trim() || !s.selected.length) return;
    const t = setTimeout(() => {
      send({
        type: 'previewPrompt',
        prompt: s.prompt,
        variables: s.vars,
        contextItems: s.contextItems,
        contextMode: s.contextMode,
        mode: s.mode,
        agents: s.selected.map((id) => ({ providerId: id, model: s.models[id] || undefined })),
        sharedInstructions: s.sharedInstructions || undefined,
        perAgentInstructions: s.perAgentEnabled ? s.perAgent : undefined,
      });
    }, 450);
    return () => clearTimeout(t);
  }, [s.prompt, s.vars, s.contextItems, s.contextMode, s.mode, s.selected, s.models, s.sharedInstructions, s.perAgentEnabled, s.perAgent]);

  useEffect(() => {
    if (!s.contextItems.length) return;
    const t = setTimeout(() => send({ type: 'previewContext', items: s.contextItems, mode: s.contextMode }), 300);
    return () => clearTimeout(t);
  }, [s.contextItems, s.contextMode]);

  const run = () => {
    if (!s.prompt.trim() || !s.selected.length) return;
    setHistory((h) => [s.prompt, ...h.filter((x) => x !== s.prompt)].slice(0, 20));
    send({
      type: 'run',
      prompt: s.prompt,
      title: s.title || undefined,
      mode: s.mode,
      contextMode: s.contextMode,
      agents: s.selected.map((id) => ({ providerId: id, model: s.models[id] || undefined })),
      contextItems: s.contextItems,
      variables: s.vars,
      sharedInstructions: s.sharedInstructions || undefined,
      perAgentInstructions: s.perAgentEnabled ? s.perAgent : undefined,
      workflow,
    });
  };
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (s.command?.name === 'run') runRef.current();
  }, [s.command?.n]);

  const answers = s.session ? latestAnswers(s.session) : [];
  const doneAnswers = answers.filter((r) => r.status === 'COMPLETED');

  return (
    <div className="stack">
      {!s.workspace.trusted && (
        <div className="alert" role="alert">
          This workspace is not trusted, so agents will not start. Use "Manage Workspace Trust" in VS Code.
        </div>
      )}
      {!s.workspace.hasFolder && <div className="alert warn">Open a folder to give agents a place to work.</div>}
      <section className="card pad compare-form" aria-label="Shared prompt">
        <div className="row">
          <h2 className="grow">Shared prompt</h2>
          <input type="text" placeholder="Session title (optional)" value={s.title} onChange={(e) => set({ title: e.target.value })} aria-label="Session title" style={{ width: 220 }} />
          <select aria-label="Prompt template" value="" onChange={(e) => e.target.value && send({ type: 'libUse', id: e.target.value })}>
            <option value="">Template…</option>
            {s.library.map((t) => (
              <option key={t.id} value={t.id}>
                {t.category}: {t.title}
              </option>
            ))}
          </select>
          <select aria-label="Prompt history" value="" onChange={(e) => e.target.value && set({ prompt: e.target.value })} disabled={!history.length}>
            <option value="">History…</option>
            {history.map((h, i) => (
              <option key={i} value={h}>
                {h.slice(0, 60).replace(/\s+/g, ' ')}
              </option>
            ))}
          </select>
        </div>
        <textarea
          ref={taRef}
          rows={8}
          value={s.prompt}
          placeholder="Write or load the shared prompt here. Markdown works. Variables: {{workspaceName}} {{currentFile}} {{selectedText}} {{gitBranch}} {{taskDescription}} {{language}} {{framework}}"
          aria-label="Shared prompt"
          onChange={(e) => set({ prompt: e.target.value, promptSource: '' })}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              run();
            }
          }}
        />
        <div className="row">
          <button onClick={() => send({ type: 'promptFrom', source: 'file' })}>Load file</button>
          <button onClick={() => send({ type: 'promptFrom', source: 'activeEditor' })}>Use active editor</button>
          <button onClick={() => send({ type: 'promptFrom', source: 'selection' })}>Use selection</button>
          <button onClick={() => send({ type: 'savePromptFile', text: s.prompt })} disabled={!s.prompt}>
            Save to file
          </button>
          <button
            onClick={() =>
              send({
                type: 'libSave',
                template: {
                  id: `user-${Date.now().toString(36)}`,
                  title: (s.title || s.prompt.split('\n')[0] || 'Prompt').slice(0, 60),
                  category: 'Saved',
                  tags: [],
                  body: s.prompt,
                  favorite: false,
                  builtin: false,
                  updatedAt: '',
                },
              })
            }
            disabled={!s.prompt}
          >
            Save as template
          </button>
          <button
            onClick={() =>
              send({
                type: 'libSave',
                template: {
                  id: `user-${Date.now().toString(36)}`,
                  title: `${(s.title || 'Prompt').slice(0, 50)} (copy)`,
                  category: 'Drafts',
                  tags: [],
                  body: s.prompt,
                  favorite: false,
                  builtin: false,
                  updatedAt: '',
                },
              })
            }
            disabled={!s.prompt}
            title="Store a copy of this prompt in the library"
          >
            Duplicate
          </button>
          <button onClick={() => send({ type: 'copy', text: s.prompt })} disabled={!s.prompt}>
            Copy
          </button>
          <button onClick={() => set({ prompt: '', promptSource: '', preview: null })} disabled={!s.prompt}>
            Clear
          </button>
          {s.promptSource && <span className="muted small">Loaded from {s.promptSource}</span>}
        </div>
        {placeholders.length > 0 && (
          <details open={placeholders.some((p) => p === 'taskDescription' || p === 'framework')}>
            <summary>
              Variables (
              {placeholders
                .filter((p, i) => placeholders.indexOf(p) === i)
                .map((p) => `{{${p}}}`)
                .join(' ')}
              )
            </summary>
            <div className="row" style={{ marginTop: 6 }}>
              <label>
                taskDescription <input type="text" value={s.vars.taskDescription} onChange={(e) => set({ vars: { ...s.vars, taskDescription: e.target.value } })} />
              </label>
              <label>
                framework <input type="text" value={s.vars.framework} onChange={(e) => set({ vars: { ...s.vars, framework: e.target.value } })} />
              </label>
              <span className="muted small">Other variables come from the editor ({s.hostVars.currentFile || 'no file'}). Environment variables are never expanded.</span>
            </div>
          </details>
        )}
      </section>

      <section className="card pad stack" aria-label="Context">
        <div className="row">
          <h3 className="grow">Context</h3>
          <label>
            Mode
            <select value={s.contextMode} onChange={(e) => set({ contextMode: e.target.value as 'explicit' | 'workspace' })} aria-label="Context mode">
              <option value="explicit">Explicit (attached only, tools off)</option>
              <option value="workspace">Workspace (agents read files, read-only)</option>
            </select>
          </label>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {s.contextMode === 'explicit'
            ? 'Only what you attach is sent. Agents run with tools off where their CLI can enforce it. Filtering does not stop an agent that has file tools from reading other files.'
            : 'Agents may read workspace files with their own read-only tools. Attached-context filtering does not limit what they read.'}
        </p>
        <div className="row">
          <button onClick={() => send({ type: 'pickContext', kind: 'files' })}>Files…</button>
          <button onClick={() => send({ type: 'pickContext', kind: 'folder' })}>Folder…</button>
          <button onClick={() => send({ type: 'pickContext', kind: 'activeEditor' })}>Active editor</button>
          <button onClick={() => send({ type: 'pickContext', kind: 'selection' })}>Selection</button>
          <button onClick={() => send({ type: 'pickContext', kind: 'gitDiff' })}>Git diff</button>
          <button onClick={() => send({ type: 'pickContext', kind: 'gitStatus' })}>Git status</button>
        </div>
        {s.contextItems.length > 0 && (
          <div className="chips" aria-label="Attached context">
            {s.contextItems.map((c) => (
              <span className="chip" key={c.id} title={c.path ?? c.label}>
                {c.kind}: {c.label}
                <button aria-label={`Remove ${c.label}`} onClick={() => dispatch({ type: 'removeContext', id: c.id })}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {s.manifest && (
          <div className="small">
            <div className="row">
              <span className="badge">{s.manifest.included.length} included</span>
              <span className="badge">{s.manifest.excluded.length} excluded</span>
              <span className="badge">{fmtNum(s.manifest.serializedBytes)} bytes serialized</span>
              <span className="badge">≈ {fmtNum(s.manifest.estimatedTokens)} tokens (estimate)</span>
              <span className="badge" title={s.manifest.hash}>
                hash {shortHash(s.manifest.hash)}
              </span>
            </div>
            {s.manifest.warnings.map((w, i) => (
              <div key={i} className="alert warn">
                {w}
              </div>
            ))}
            <details>
              <summary>Files in context</summary>
              <ul className="plain">
                {s.manifest.included.map((i) => (
                  <li key={i.path}>
                    {i.path}{' '}
                    <span className="muted">
                      ({fmtNum(i.bytes)} B{i.redactions ? `, ${i.redactions} redacted` : ''})
                    </span>
                  </li>
                ))}
              </ul>
              {s.manifest.excluded.length > 0 && (
                <>
                  <strong>Left out</strong>
                  <ul className="plain">
                    {s.manifest.excluded.slice(0, 200).map((i, k) => (
                      <li key={k}>
                        {i.path} <span className="muted">— {i.reason}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </details>
          </div>
        )}
      </section>

      <section className="card pad stack" aria-label="Agents">
        <div className="row">
          <h3 className="grow">Agents</h3>
          <label>
            Run mode
            <select value={s.mode} onChange={(e) => set({ mode: e.target.value as 'compare' | 'implement' })} aria-label="Run mode">
              <option value="compare">Compare responses (no file changes)</option>
              <option value="implement">Compare implementations (Git worktrees)</option>
            </select>
          </label>
        </div>
        <div className="agentpick tiles" data-count={enabledProviders.length} role="group" aria-label="Choose agents">
          {enabledProviders.length === 0 && <span className="muted">No agent is enabled. Open the Agents page.</span>}
          {enabledProviders.map((p) => (
            <label key={p.id} className={p.installed ? '' : 'off'} title={p.health.message}>
              <span className="agentname">
                <input type="checkbox" checked={s.selected.includes(p.id)} onChange={() => dispatch({ type: 'toggleAgent', id: p.id })} />
                <span className={`dot ${dot(p)}`} aria-hidden="true" /> {p.displayName}
                {!p.installed && <span className="muted small"> (not installed)</span>}
                {p.installed && p.auth.state === 'unauthenticated' && <span className="muted small"> (sign in)</span>}
                {p.installed && p.health.state === 'unverified' && (
                  <span className="muted small" title={p.health.message}>
                    {' '}
                    (sign-in unverified)
                  </span>
                )}
              </span>
              <ModelPicker p={p} value={s.models[p.id] ?? ''} onChange={(v) => set({ models: { ...s.models, [p.id]: v } })} />
            </label>
          ))}
        </div>
        <details>
          <summary>Instructions</summary>
          <div className="stack" style={{ marginTop: 6 }}>
            <label className="stack" style={{ gap: 2 }}>
              Shared instructions (sent to every agent, shown in the preview)
              <textarea rows={2} value={s.sharedInstructions} onChange={(e) => set({ sharedInstructions: e.target.value })} />
            </label>
            <label>
              <input type="checkbox" checked={s.perAgentEnabled} onChange={(e) => set({ perAgentEnabled: e.target.checked })} /> Allow agent-specific instructions (agents then no longer get an
              identical prompt)
            </label>
            {s.perAgentEnabled &&
              s.selected.map((id) => (
                <label key={id} className="stack" style={{ gap: 2 }}>
                  {s.providers.find((p) => p.id === id)?.displayName ?? id} only
                  <textarea rows={2} value={s.perAgent[id] ?? ''} onChange={(e) => set({ perAgent: { ...s.perAgent, [id]: e.target.value } })} />
                </label>
              ))}
          </div>
        </details>
        <div className="row">
          <button className="primary" onClick={run} disabled={!s.prompt.trim() || !s.selected.length || !s.workspace.trusted} title="Ctrl+Enter">
            Run All
          </button>
          <button className="danger" onClick={() => send({ type: 'cancelAll' })} disabled={!running}>
            Cancel All
          </button>
          <button onClick={() => send({ type: 'savePromptFile', text: s.prompt })} disabled={!s.prompt}>
            Save Prompt
          </button>
          <button onClick={() => set({ prompt: '', preview: null })}>Clear</button>
          <label title="After the answers arrive: cross review, AI judge, consolidation, then ask for your approval">
            <input type="checkbox" checked={workflow} onChange={(e) => setWorkflow(e.target.checked)} /> Run full workflow
          </label>
          <span className="spacer" />
          <button onClick={() => setPreviewOpen((v) => !v)} aria-expanded={previewOpen}>
            {previewOpen ? 'Hide' : 'Show'} what will be sent
          </button>
        </div>
        {s.preview && (
          <div className="small muted" aria-live="polite">
            {s.preview.disclosure[0]} {s.preview.perAgent.some((a) => a.blocked) && <strong style={{ color: 'var(--vscode-errorForeground)' }}> Some agents are blocked, see details.</strong>}
          </div>
        )}
        {previewOpen && s.preview && (
          <div className="stack">
            <div>
              <strong>Resolved prompt</strong> <span className="muted small">{s.preview.used.length ? `variables used: ${s.preview.used.join(', ')}` : ''}</span>
              <div className="preview">{s.preview.resolvedPrompt}</div>
            </div>
            {s.preview.disclosure.map((d, i) => (
              <div key={i} className="small">
                {d}
              </div>
            ))}
            {s.preview.warnings.map((w, i) => (
              <div key={i} className="alert warn">
                {w}
              </div>
            ))}
            <table className="data">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Sent</th>
                  <th>Prompt hash</th>
                  <th>Changes to the shared prompt</th>
                  <th>Safety boundary</th>
                </tr>
              </thead>
              <tbody>
                {s.preview.perAgent.map((a) => (
                  <tr key={a.providerId}>
                    <td>
                      {a.displayName}
                      {a.blocked && <div className="alert">{a.blocked}</div>}
                    </td>
                    <td>{fmtNum(a.chars)} chars</td>
                    <td>
                      <code>{shortHash(a.hash)}</code>
                    </td>
                    <td>{a.transformations.length ? a.transformations.join(' ') : 'none (identical)'}</td>
                    <td>
                      {a.security ? (
                        <details>
                          <summary>{a.security.access}</summary>
                          <ul className="plain">
                            {a.security.enforced.map((x, i) => (
                              <li key={'e' + i}>✔ {x}</li>
                            ))}
                            {a.security.notEnforced.map((x, i) => (
                              <li key={'n' + i}>✖ {x}</li>
                            ))}
                          </ul>
                        </details>
                      ) : (
                        '-'
                      )}
                      {a.problems.map((p, i) => (
                        <div className="small muted" key={i}>
                          {p}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {s.session ? (
        <section aria-label="Responses" className="stack">
          <div className="row">
            <h2 className="grow" title={s.session.id}>
              {s.session.title}
            </h2>
            <span className="muted small">
              prompt hash {shortHash(s.session.prompt.hash)} · {s.session.mode} · {s.session.contextMode} context{s.session.context ? ` · context ${shortHash(s.session.context.hash)}` : ''}
            </span>
          </div>
          {s.session.runs.some((r) => r.status === 'INTERRUPTED') && <div className="alert warn">Some agents were interrupted when VS Code stopped. Use Retry on a panel to run them again.</div>}
          <div className="row">
            <label>
              Layout
              <select
                value={s.layout}
                onChange={(e) => {
                  const v = e.target.value as typeof s.layout;
                  set({ layout: v });
                  send({ type: 'updateSetting', key: 'ui.layout', value: v });
                }}
                aria-label="Layout"
              >
                <option value="two">Two columns</option>
                <option value="three">Three columns</option>
                <option value="four">Four columns</option>
                <option value="grid">Grid (2 × 2 for four agents)</option>
                <option value="stacked">Stacked</option>
                <option value="focus">Focused (one agent)</option>
              </select>
            </label>
            <label>
              <input type="checkbox" checked={s.syncScroll} onChange={(e) => set({ syncScroll: e.target.checked })} /> Synchronized scrolling
            </label>
            {s.session.runs.some((r) => r.status === 'FAILED' || r.status === 'TIMED_OUT' || r.status === 'INTERRUPTED') && s.session.mode === 'compare' && (
              <button onClick={() => send({ type: 'retry', sessionId: s.session!.id })}>Retry failed agents</button>
            )}
          </div>
          <ResponseGrid session={s.session} providers={s.providers} layout={s.layout} syncScroll={s.syncScroll} focusProvider={s.focusProvider} onFocus={(id) => set({ focusProvider: id })} />
          <div className="row card pad" role="toolbar" aria-label="Session actions">
            <button
              disabled={doneAnswers.length < 2}
              onClick={() => {
                if (doneAnswers.length >= 2) send({ type: 'diffRuns', sessionId: s.session!.id, runIdA: doneAnswers[0]!.runId, runIdB: doneAnswers[1]!.runId });
              }}
              title="Open the first two answers in the VS Code diff editor"
            >
              Compare
            </button>
            <button
              disabled={doneAnswers.length < 2}
              onClick={() => {
                set({ page: 'review' });
              }}
            >
              Run AI Judge
            </button>
            <button
              disabled={doneAnswers.length < 2}
              onClick={() => {
                set({ page: 'review' });
              }}
            >
              Cross Review
            </button>
            <button onClick={() => send({ type: 'exportSession', sessionId: s.session!.id, formats: ['markdown', 'json', 'html'] })}>Export</button>
            <span className="muted small">Answer status: {answers.map((r) => `${r.providerId} ${STATUS_LABEL[r.status].toLowerCase()}`).join(' · ')}</span>
          </div>
          {s.session.consolidated && <p className="small muted">A consolidated answer exists. See the Review page.</p>}
          {answers.some((r) => statusTone(r.status) === 'bad') && (
            <p className="small muted">A failed agent never stops the others. Sign-in or install problems are explained in the panel and on the Agents page.</p>
          )}
        </section>
      ) : (
        <div className="empty">Responses appear here, one panel per agent, streaming as they arrive.</div>
      )}
    </div>
  );
}
