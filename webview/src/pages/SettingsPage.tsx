import { useApp } from '../ctx';
import { send } from '../vscode';
import type { StudioSettings } from '../../../src/shared/settingsTypes';

function Num({ k, v, min, max, label, unit }: { k: string; v: number; min: number; max: number; label: string; unit?: string }) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        defaultValue={v}
        key={v}
        style={{ width: 90 }}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n !== v) send({ type: 'updateSetting', key: k as 'execution.maxParallel', value: Math.round(n) });
        }}
      />{' '}
      {unit}
    </label>
  );
}

export function SettingsPage() {
  const { state: s } = useApp();
  const c = s.settings as StudioSettings | null;
  if (!c) return <div className="empty">Loading…</div>;
  const set = (key: string, value: unknown) => send({ type: 'updateSetting', key: key as 'ui.layout', value });
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Settings</h2>
        <button onClick={() => send({ type: 'openVsCodeSettings' })}>Open all in VS Code settings</button>
        <button onClick={() => send({ type: 'openOutput' })}>Show output log</button>
      </div>
      <section className="card pad stack" aria-label="Security">
        <h3>Security</h3>
        <label>
          Policy
          <select value={c.security.policy} onChange={(e) => set('security.policy', e.target.value)}>
            <option value="strict">Strict: block when an agent cannot enforce the requested limits</option>
            <option value="standard">Standard: ask me before running agents that cannot enforce limits</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={c.security.allowUnrestrictedAgents} onChange={(e) => set('security.allowUnrestrictedAgents', e.target.checked)} /> Allow agents that cannot limit file writes
          to edit files in implementation mode (not recommended)
        </label>
        <label>
          <input type="checkbox" checked={c.context.redactSecrets} onChange={(e) => set('context.redactSecrets', e.target.checked)} /> Replace secret-looking values in attached context and exports
          with [REDACTED]
        </label>
        <label>
          <input type="checkbox" checked={c.export.includeRawLogs} onChange={(e) => set('export.includeRawLogs', e.target.checked)} /> Include raw CLI logs in exports (redacted, off by default)
        </label>
        <p className="muted small">Changing these asks for confirmation. Settings that choose which program to run, custom agents and the storage folder can only be changed in VS Code settings.</p>
      </section>
      <section className="card pad stack" aria-label="Execution">
        <h3>Execution</h3>
        <div className="row">
          <label>
            Default run mode{' '}
            <select value={c.execution.defaultMode} onChange={(e) => set('execution.defaultMode', e.target.value)}>
              <option value="compare">Compare responses</option>
              <option value="implement">Compare implementations</option>
            </select>
          </label>
          <label>
            Default context{' '}
            <select value={c.execution.contextMode} onChange={(e) => set('execution.contextMode', e.target.value)}>
              <option value="explicit">Explicit</option>
              <option value="workspace">Workspace</option>
            </select>
          </label>
        </div>
        <div className="row">
          <Num k="execution.maxParallel" v={c.execution.maxParallel} min={1} max={8} label="Parallel agents" />
          <Num k="execution.timeoutSeconds" v={c.execution.timeoutSeconds} min={10} max={7200} label="Per-agent timeout" unit="s" />
          <Num k="execution.globalTimeoutSeconds" v={c.execution.globalTimeoutSeconds} min={10} max={14400} label="Whole-run timeout" unit="s" />
          <Num k="execution.retryMaxAttempts" v={c.execution.retryMaxAttempts} min={0} max={3} label="Automatic retries" />
        </div>
        <p className="muted small">Automatic retries apply to comparison runs that failed for temporary reasons. They never apply to sign-in errors or to implementation runs.</p>
      </section>
      <section className="card pad stack" aria-label="Display and data">
        <h3>Display and data</h3>
        <div className="row">
          <label>
            Layout{' '}
            <select value={c.ui.layout} onChange={(e) => set('ui.layout', e.target.value)}>
              <option value="two">Two columns</option>
              <option value="three">Three columns</option>
              <option value="four">Four columns</option>
              <option value="grid">Grid (2 × 2 for four agents)</option>
              <option value="stacked">Stacked</option>
              <option value="focus">Focused</option>
            </select>
          </label>
          <Num k="sessions.retentionDays" v={c.sessions.retentionDays} min={0} max={3650} label="Keep sessions for" unit="days (0 = forever)" />
          <Num k="context.maxBytes" v={c.context.maxBytes} min={1000} max={5000000} label="Context limit" unit="bytes" />
          <label>
            Log level{' '}
            <select value={c.logging.level} onChange={(e) => set('logging.level', e.target.value)}>
              <option>error</option>
              <option>warn</option>
              <option>info</option>
              <option>debug</option>
            </select>
          </label>
        </div>
        <label>
          Extra paths to leave out of context (one glob per line)
          <textarea
            rows={3}
            defaultValue={c.context.ignorePatterns.join('\n')}
            key={c.context.ignorePatterns.join('|')}
            onBlur={(e) =>
              set(
                'context.ignorePatterns',
                e.target.value
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean),
              )
            }
          />
        </label>
        <p className="muted small">Always left out, whatever you set here: .env files, private keys, credential folders (.aws, .ssh, .codex, .gemini, .grok), Terraform state and database backups.</p>
      </section>
      <section className="card pad stack" aria-label="Enabled agents">
        <h3>Enabled and default agents</h3>
        <div className="agentpick">
          {s.providers.map((p) => (
            <span key={p.id} className="card pad">
              <strong>{p.displayName}</strong>
              <div className="row">
                <label>
                  <input
                    type="checkbox"
                    checked={c.providers.enabled.includes(p.id)}
                    onChange={() => set('providers.enabled', c.providers.enabled.includes(p.id) ? c.providers.enabled.filter((x) => x !== p.id) : [...c.providers.enabled, p.id])}
                  />{' '}
                  enabled
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={c.providers.default.includes(p.id)}
                    onChange={() => set('providers.default', c.providers.default.includes(p.id) ? c.providers.default.filter((x) => x !== p.id) : [...c.providers.default, p.id])}
                  />{' '}
                  selected by default
                </label>
              </div>
            </span>
          ))}
        </div>
      </section>
      <section className="card pad" aria-label="Privacy">
        <h3>Privacy</h3>
        <ul className="plain small">
          <li>No telemetry. The extension makes no network requests of its own.</li>
          <li>Sessions, exports and logs stay in the extension's storage folder on this computer.</li>
          <li>Only the agent CLIs you run contact their own providers, using their own sign-in.</li>
        </ul>
      </section>
    </div>
  );
}
