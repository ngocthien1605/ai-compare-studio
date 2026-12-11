import { useApp } from '../ctx';
import { send } from '../vscode';
import type { Enforcement, ProviderStatus } from '../../../src/core/types';

const ENF: Record<Enforcement, string> = { verified: 'verified here', documented: 'documented, not tested here', none: 'not supported' };

function Card({ p }: { p: ProviderStatus }) {
  const act = (action: 'openDocs' | 'openAuthTerminal' | 'configurePath' | 'configureModel' | 'toggle' | 'trust' | 'test' | 'installHelp') =>
    send({ type: 'providerAction', providerId: p.id, action });
  const tone = p.health.state === 'ready' ? 'ok' : p.health.state === 'error' ? 'bad' : p.health.state === 'disabled' ? '' : 'warn';
  const c = p.capabilities;
  return (
    <article className="card pad stack agent-card" aria-label={p.displayName} data-testid={`provider-${p.id}`}>
      <div className="row">
        <h3 className="grow">
          {p.displayName}
          {p.isCustom ? ' (custom)' : ''}
        </h3>
        <span className={`badge ${tone}`} role="status">
          {p.health.state}
        </span>
      </div>
      <p style={{ margin: 0 }}>{p.health.message}</p>
      <dl className="kv small">
        <dt>Installed</dt>
        <dd>{p.installed ? `yes, version ${p.version ?? 'unknown'}` : 'no'}</dd>
        {p.executablePath && (
          <>
            <dt>Executable</dt>
            <dd>
              <code>{p.executablePath}</code>
            </dd>
          </>
        )}
        <dt>Sign-in</dt>
        <dd>
          {p.auth.state}: {p.auth.detail}
        </dd>
        <dt>Default model</dt>
        <dd>{p.defaultModel ?? 'CLI default'}</dd>
        {p.lastRun && (
          <>
            <dt>Last run</dt>
            <dd>
              {p.lastRun.status} at {new Date(p.lastRun.at).toLocaleString()}
            </dd>
          </>
        )}
      </dl>
      <details>
        <summary>Capabilities</summary>
        <table className="data small">
          <tbody>
            <tr>
              <th>Streaming</th>
              <td>{c.streaming === 'delta' ? 'text as it is written' : c.streaming === 'item' ? 'one message at a time' : 'at the end only'}</td>
            </tr>
            <tr>
              <th>Structured events</th>
              <td>{c.structuredEvents ? 'yes' : 'no (plain text)'}</td>
            </tr>
            <tr>
              <th>Resume a session</th>
              <td>{c.resume ? 'yes' : 'no'}</td>
            </tr>
            <tr>
              <th>Tools off</th>
              <td>{ENF[c.noTools]}</td>
            </tr>
            <tr>
              <th>Read-only</th>
              <td>{ENF[c.readOnly]}</td>
            </tr>
            <tr>
              <th>Write inside workspace</th>
              <td>{ENF[c.workspaceWrite]}</td>
            </tr>
            <tr>
              <th>Token usage</th>
              <td>{c.usage ? 'reported by the CLI' : 'not reported'}</td>
            </tr>
            <tr>
              <th>Cost</th>
              <td>{c.cost ? 'reported by the CLI (an estimate on subscriptions)' : 'not reported'}</td>
            </tr>
            <tr>
              <th>Model list</th>
              <td>{p.models.supported ? p.models.list.join(', ') || 'available' : p.models.note}</td>
            </tr>
            <tr>
              <th>Prompt delivery</th>
              <td>{c.stdinPrompt ? 'standard input' : `command line (max ${c.maxPromptChars ?? '?'} characters)`}</td>
            </tr>
          </tbody>
        </table>
        <ul className="plain small">
          {c.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      </details>
      <div className="actions">
        <div className="row">
          <button onClick={() => act('toggle')}>{p.enabled ? 'Disable' : 'Enable'}</button>
          <button onClick={() => send({ type: 'refreshProviders', providerId: p.id })}>Re-check</button>
          <button onClick={() => act('test')} disabled={!p.installed || !p.enabled || (p.isCustom && !p.trusted)} title="Sends one short prompt. Uses a small amount of quota.">
            Test connection
          </button>
        </div>
        <div className="row">
          {!p.installed && <button onClick={() => act('installHelp')}>How to install</button>}
          {p.installed && p.auth.state !== 'authenticated' && !p.isCustom && (
            <button onClick={() => act('openAuthTerminal')} title="Opens a terminal with the sign-in command typed in. You press Enter.">
              Sign in…
            </button>
          )}
          {p.isCustom && !p.trusted && (
            <button className="primary" onClick={() => act('trust')}>
              Review and trust…
            </button>
          )}
          <button onClick={() => act('configurePath')}>Set path…</button>
          <button onClick={() => act('configureModel')}>Set model…</button>
          <button className="link" onClick={() => act('openDocs')}>
            Docs
          </button>
        </div>
      </div>
    </article>
  );
}

export function AgentsPage() {
  const { state: s } = useApp();
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Agents</h2>
        <button onClick={() => send({ type: 'refreshProviders' })}>Re-check all</button>
        <button onClick={() => send({ type: 'runDiagnostics' })}>Run diagnostics</button>
        <button onClick={() => send({ type: 'openVsCodeSettings' })}>Custom agents (settings)</button>
      </div>
      <p className="muted small">
        These are command-line tools already installed on your computer. AI Compare Studio runs them with your own sign-in and never reads their stored tokens. It does not install anything for you.
      </p>
      <div className="agent-cards" data-count={s.providers.length}>
        {s.providers.map((p) => (
          <Card key={p.id} p={p} />
        ))}
      </div>
      {s.diagnostics && (
        <details open>
          <summary>Diagnostics report</summary>
          <pre className="preview">{s.diagnostics}</pre>
          <button onClick={() => send({ type: 'copy', text: s.diagnostics ?? '' })}>Copy</button>
        </details>
      )}
    </div>
  );
}
