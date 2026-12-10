import { useMemo, useState } from 'react';
import { useApp } from '../ctx';
import { send } from '../vscode';
import type { PromptTemplate } from '../../../src/core/types';
import { searchTemplates } from '../../../src/core/templateSearch';

export function LibraryPage() {
  const { state: s } = useApp();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [fav, setFav] = useState(false);
  const [edit, setEdit] = useState<PromptTemplate | null>(null);
  const cats = useMemo(() => [...new Set(s.library.map((t) => t.category))].sort(), [s.library]);
  const list = searchTemplates(s.library, q).filter((t) => (!cat || t.category === cat) && (!fav || t.favorite));
  const newTemplate = (): PromptTemplate => ({ id: `user-${Date.now().toString(36)}`, title: '', category: 'Custom', tags: [], body: '', favorite: false, builtin: false, updatedAt: '' });
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Prompt library</h2>
        <input type="text" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search prompts" />
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {cats.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} /> Favorites
        </label>
        <button onClick={() => setEdit(newTemplate())}>New</button>
        <button onClick={() => send({ type: 'libImport' })}>Import…</button>
        <button onClick={() => send({ type: 'libExport' })}>Export…</button>
      </div>
      {edit && (
        <section className="card pad stack" aria-label="Edit template">
          <div className="row">
            <input type="text" placeholder="Title" aria-label="Title" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} className="grow" />
            <input type="text" placeholder="Category" aria-label="Category" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })} />
            <input
              type="text"
              placeholder="tags, comma separated"
              aria-label="Tags"
              value={edit.tags.join(', ')}
              onChange={(e) =>
                setEdit({
                  ...edit,
                  tags: e.target.value
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
          <textarea
            rows={10}
            value={edit.body}
            aria-label="Template body"
            onChange={(e) => setEdit({ ...edit, body: e.target.value })}
            placeholder="Prompt text. Variables: {{workspaceName}} {{currentFile}} {{selectedText}} {{gitBranch}} {{taskDescription}} {{language}} {{framework}}"
          />
          <div className="row">
            <button
              className="primary"
              disabled={!edit.title.trim() || !edit.body.trim()}
              onClick={() => {
                send({ type: 'libSave', template: edit });
                setEdit(null);
              }}
            >
              Save
            </button>
            <button onClick={() => setEdit(null)}>Cancel</button>
            {edit.builtin && <span className="muted small">Built-in templates cannot be changed. Saving makes your own copy.</span>}
          </div>
        </section>
      )}
      {list.length === 0 ? (
        <div className="empty">No templates match.</div>
      ) : (
        <div className="cards">
          {list.map((t) => (
            <article key={t.id} className="card pad stack" aria-label={t.title}>
              <div className="row">
                <strong className="grow">{t.title}</strong>
                <button onClick={() => send({ type: 'libFavorite', id: t.id })} aria-pressed={t.favorite} aria-label={t.favorite ? 'Remove from favorites' : 'Add to favorites'}>
                  {t.favorite ? '★' : '☆'}
                </button>
              </div>
              <div className="muted small">
                {t.category}
                {t.tags.length ? ' · ' + t.tags.join(', ') : ''}
                {t.builtin ? ' · built-in' : ''}
              </div>
              <div className="small" style={{ maxHeight: 90, overflow: 'hidden', whiteSpace: 'pre-wrap' }}>
                {t.body.slice(0, 260)}
              </div>
              <div className="row">
                <button className="primary" onClick={() => send({ type: 'libUse', id: t.id })}>
                  Use
                </button>
                <button onClick={() => setEdit(t.builtin ? { ...t, id: `user-${Date.now().toString(36)}`, builtin: false, title: t.title + ' (copy)' } : t)}>{t.builtin ? 'Customize' : 'Edit'}</button>
                <button onClick={() => send({ type: 'libDuplicate', id: t.id })}>Duplicate</button>
                {!t.builtin && (
                  <button className="danger" onClick={() => send({ type: 'libDelete', id: t.id })}>
                    Delete
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
