import { useEffect, useReducer } from 'react';
import { Ctx } from './ctx';
import { initialState, reducer, type Page } from './state';
import { onHostMessage, send } from './vscode';
import { Toasts } from './components/Toasts';
import { ComparePage } from './pages/ComparePage';
import { SessionsPage } from './pages/SessionsPage';
import { ReviewPage } from './pages/ReviewPage';
import { WorktreesPage } from './pages/WorktreesPage';
import { AgentsPage } from './pages/AgentsPage';
import { LibraryPage } from './pages/LibraryPage';
import { SettingsPage } from './pages/SettingsPage';
import { isActive } from './state';

const TABS: { id: Page; label: string }[] = [
  { id: 'compare', label: 'Compare' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'review', label: 'Review' },
  { id: 'worktrees', label: 'Worktrees' },
  { id: 'agents', label: 'Agents' },
  { id: 'library', label: 'Prompt Library' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  useEffect(() => {
    const off = onHostMessage((m) => dispatch({ type: 'host', m }));
    send({ type: 'ready' });
    return off;
  }, []);

  const running = !!state.session && state.session.runs.some(isActive);
  const Page = { compare: ComparePage, sessions: SessionsPage, review: ReviewPage, worktrees: WorktreesPage, agents: AgentsPage, library: LibraryPage, settings: SettingsPage }[state.page];
  const ready = state.providers.filter((p) => p.health.state === 'ready').length;
  const unverified = state.providers.filter((p) => p.health.state === 'unverified').length;

  const onTabKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === state.page);
    const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1;
    if (n >= 0) {
      e.preventDefault();
      dispatch({ type: 'set', patch: { page: TABS[(n + TABS.length) % TABS.length]!.id } });
    }
  };

  return (
    <Ctx.Provider value={{ state, dispatch }}>
      <div className="app">
        <div className="topbar">
          <span className="brand">AI COMPARE STUDIO</span>
          <span className="muted small">{state.workspace.name || 'no folder'}</span>
          <span className="spacer" />
          <span className="muted small" aria-live="polite">
            {state.ready ? `${ready} of ${state.providers.length} agents ready${unverified ? `, ${unverified} sign-in unverified` : ''}` : 'Loading…'}
          </span>
          {running && (
            <span className="badge run">
              <span className="spinner" aria-hidden="true" /> running
            </span>
          )}
          {running && (
            <button className="danger" onClick={() => send({ type: 'cancelAll' })}>
              Cancel all
            </button>
          )}
        </div>
        <div className="tabs" role="tablist" aria-label="Pages" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              className="tab"
              id={`tab-${t.id}`}
              aria-selected={state.page === t.id}
              aria-controls="page"
              tabIndex={state.page === t.id ? 0 : -1}
              onClick={() => dispatch({ type: 'set', patch: { page: t.id } })}
            >
              {t.label}
            </button>
          ))}
        </div>
        {state.busy && (
          <div className="busy" role="status">
            {state.busy}…
          </div>
        )}
        <main className="page" id="page" role="tabpanel" aria-labelledby={`tab-${state.page}`}>
          {state.ready ? <Page /> : <div className="empty">Loading AI Compare Studio…</div>}
        </main>
        <Toasts />
      </div>
    </Ctx.Provider>
  );
}
