import { useEffect } from 'react';
import { useApp } from '../ctx';

export function Toasts() {
  const { state, dispatch } = useApp();
  useEffect(() => {
    if (!state.toasts.length) return;
    const t = setTimeout(() => dispatch({ type: 'dismissToast', id: state.toasts[0]!.id }), 7000);
    return () => clearTimeout(t);
  }, [state.toasts, dispatch]);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {state.toasts.map((t) => (
        <div key={t.id} className={`toast ${t.level}`}>
          <span className="grow">{t.text}</span>
          <button className="link" onClick={() => dispatch({ type: 'dismissToast', id: t.id })} aria-label="Dismiss">
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}
