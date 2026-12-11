import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderStatus, RunRecord, Session } from '../../../src/core/types';
import type { Layout } from '../state';
import { isActive } from '../state';
import { AgentPanel } from './AgentPanel';

/** The answers of the latest attempt of each provider. Reviews, judges and consolidation have their own views. */
export function latestAnswers(session: Session): RunRecord[] {
  const by = new Map<string, RunRecord>();
  for (const r of session.runs) if (r.role === 'response' || r.role === 'implementation') by.set(r.providerId, r);
  return [...by.values()];
}

export function ResponseGrid({
  session,
  providers,
  layout,
  syncScroll,
  focusProvider,
  onFocus,
}: {
  session: Session;
  providers: ProviderStatus[];
  layout: Layout;
  syncScroll: boolean;
  focusProvider: string | null;
  onFocus: (id: string) => void;
}) {
  const runs = latestAnswers(session);
  const [now, setNow] = useState(Date.now());
  const [weights, setWeights] = useState<number[]>([]);
  const bodies = useRef(new Map<string, HTMLDivElement>());
  const syncing = useRef(false);
  const anyActive = runs.some(isActive);

  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyActive]);

  const register = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) bodies.current.set(id, el);
    else bodies.current.delete(id);
  }, []);

  const onScroll = useCallback(
    (el: HTMLDivElement) => {
      if (!syncScroll || syncing.current) return;
      syncing.current = true;
      const ratio = el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight);
      for (const other of bodies.current.values()) if (other !== el) other.scrollTop = ratio * Math.max(0, other.scrollHeight - other.clientHeight);
      requestAnimationFrame(() => (syncing.current = false));
    },
    [syncScroll],
  );

  if (!runs.length) return null;
  const prov = (id: string) => providers.find((p) => p.id === id);
  const mk = (r: RunRecord, style?: React.CSSProperties) => (
    <AgentPanel
      key={r.runId}
      run={r}
      session={session}
      provider={prov(r.providerId)}
      others={runs.filter((o) => o.runId !== r.runId && o.status === 'COMPLETED')}
      now={now}
      onScroll={onScroll}
      registerBody={register}
      style={style}
    />
  );

  if (layout === 'focus') {
    const cur = runs.find((r) => r.providerId === focusProvider) ?? runs[0]!;
    return (
      <div>
        <div role="tablist" className="tabs" aria-label="Agents">
          {runs.map((r) => (
            <button key={r.runId} role="tab" className="tab" aria-selected={r.runId === cur.runId} onClick={() => onFocus(r.providerId)}>
              {prov(r.providerId)?.displayName ?? r.providerId} · {r.status.toLowerCase()}
            </button>
          ))}
        </div>
        <div className="panels focus">{mk(cur)}</div>
      </div>
    );
  }
  const gridProps = { 'data-count': runs.length, 'data-wide': runs.length === 3 || runs.length >= 5 ? 3 : 2 };
  if (layout === 'grid' || layout === 'stacked')
    return (
      <div className={`panels ${layout}`} {...gridProps}>
        {runs.map((r) => mk(r))}
      </div>
    );

  // Two, three or four columns with draggable dividers. With more agents than columns they are shown as a grid instead.
  const cols = layout === 'two' ? 2 : layout === 'three' ? 3 : 4;
  if (runs.length > cols)
    return (
      <div className="panels grid" {...gridProps}>
        {runs.map((r) => mk(r))}
      </div>
    );
  const w = (i: number) => weights[i] ?? 1;
  const startDrag = (i: number, e: React.MouseEvent | React.KeyboardEvent) => {
    if ('key' in e) {
      const d = e.key === 'ArrowLeft' ? -0.1 : e.key === 'ArrowRight' ? 0.1 : 0;
      if (!d) return;
      e.preventDefault();
      setWeights((cur) => {
        const n = runs.map((_, k) => cur[k] ?? 1);
        n[i] = Math.max(0.3, n[i]! + d);
        n[i + 1] = Math.max(0.3, n[i + 1]! - d);
        return n;
      });
      return;
    }
    const startX = e.clientX;
    const base = runs.map((_, k) => w(k));
    const total = (e.currentTarget.parentElement?.clientWidth ?? 1000) / base.reduce((a, b) => a + b, 0);
    const move = (ev: MouseEvent) => {
      const d = (ev.clientX - startX) / total;
      setWeights(() => {
        const n = [...base];
        n[i] = Math.max(0.3, base[i]! + d);
        n[i + 1] = Math.max(0.3, base[i + 1]! - d);
        return n;
      });
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div className="panels cols">
      {runs.map((r, i) => (
        <div key={r.runId} style={{ display: 'contents' }}>
          {mk(r, { flex: `${w(i)} 1 0` })}
          {i < runs.length - 1 && (
            <div className="splitter" role="separator" aria-orientation="vertical" aria-label="Resize panels" tabIndex={0} onMouseDown={(e) => startDrag(i, e)} onKeyDown={(e) => startDrag(i, e)} />
          )}
        </div>
      ))}
    </div>
  );
}
