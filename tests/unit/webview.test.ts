// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../webview/src/markdown';
import { initialState, reducer, type State } from '../../webview/src/state';
import type { RunRecord, Session } from '../../src/core/types';

describe('markdown rendering of untrusted agent output', () => {
  it('removes scripts, event handlers, images, forms and styles', () => {
    const html = renderMarkdown(
      [
        '<script>alert(1)</script>',
        '<img src=x onerror=alert(1)>',
        '<a href="javascript:alert(1)" onclick="alert(2)">link</a>',
        '<iframe src="https://evil.example"></iframe>',
        '<form action="https://evil.example"><input name=x></form>',
        '<div style="position:fixed">styled</div>',
        '<svg><script>alert(3)</script></svg>',
        '![tracking](https://evil.example/pixel.png)',
      ].join('\n\n'),
    );
    expect(html).not.toMatch(/<script|onerror|onclick|javascript:|<iframe|<form|<input|style=|<svg|<img|evil\.example\/pixel/i);
    expect(html).toContain('link');
  });

  it('never leaves a clickable href', () => {
    const html = renderMarkdown('[docs](https://example.com/page)');
    expect(html).not.toMatch(/href=/);
    expect(html).toContain('title="https://example.com/page"');
  });

  it('highlights fenced code, escapes it and offers a copy button', () => {
    const html = renderMarkdown('~~~ts\nconst a: number = 1; // <b>x</b>\n~~~');
    expect(html).toContain('hljs');
    expect(html).toContain('data-copy');
    expect(html).not.toContain('<b>x</b>');
  });

  it('does not throw on unknown fence languages', () => {
    expect(renderMarkdown('~~~nonsense-lang\n<x>\n~~~')).toContain('&lt;x&gt;');
  });
});

const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  runId: 'r1',
  providerId: 'claude',
  role: 'response',
  status: 'RUNNING',
  attempt: 1,
  text: '',
  tools: [],
  warnings: [],
  queuedAt: 'x',
  ...over,
});
const session = (runs: RunRecord[]): Session => ({
  schema: 1,
  id: 's1',
  title: 't',
  createdAt: '',
  updatedAt: '',
  workspaceId: '',
  workspaceName: '',
  mode: 'compare',
  contextMode: 'explicit',
  prompt: { raw: '', resolved: '', variables: {}, unresolved: [], hash: '', createdAt: '' },
  agents: [],
  settings: { timeoutSeconds: 1, globalTimeoutSeconds: 1, maxParallel: 1, retryMaxAttempts: 0, securityPolicy: 'strict' },
  runs,
  judgements: [],
  errors: [],
});

describe('webview state reducer', () => {
  const base: State = { ...initialState, session: session([run(), run({ runId: 'r2', providerId: 'codex' })]) };
  it('appends streamed text only to the matching run', () => {
    let s = reducer(base, { type: 'host', m: { type: 'runPatch', sessionId: 's1', runId: 'r1', patch: {}, textDelta: 'Hel' } });
    s = reducer(s, { type: 'host', m: { type: 'runPatch', sessionId: 's1', runId: 'r1', patch: { status: 'COMPLETED' }, textDelta: 'lo' } });
    expect(s.session!.runs[0]!.text).toBe('Hello');
    expect(s.session!.runs[0]!.status).toBe('COMPLETED');
    expect(s.session!.runs[1]!.text).toBe('');
  });
  it('ignores patches for another session', () => {
    const s = reducer(base, { type: 'host', m: { type: 'runPatch', sessionId: 'other', runId: 'r1', patch: { status: 'FAILED' } } });
    expect(s).toBe(base);
  });
  it('keeps the typed prompt when a command prompt arrives with onlyIfEmpty', () => {
    const typed = { ...base, prompt: 'my text' };
    expect(reducer(typed, { type: 'host', m: { type: 'promptText', text: 'default', source: 'x', onlyIfEmpty: true } }).prompt).toBe('my text');
    expect(reducer(base, { type: 'host', m: { type: 'promptText', text: 'default', source: 'x', onlyIfEmpty: true } }).prompt).toBe('default');
  });
  it('toggles agents and removes context items', () => {
    let s = reducer({ ...base, selected: ['claude'] }, { type: 'toggleAgent', id: 'codex' });
    expect(s.selected).toEqual(['claude', 'codex']);
    s = reducer(s, { type: 'toggleAgent', id: 'claude' });
    expect(s.selected).toEqual(['codex']);
    s = reducer({ ...s, contextItems: [{ id: 'a', kind: 'file', label: 'a' }] }, { type: 'removeContext', id: 'a' });
    expect(s.contextItems).toEqual([]);
  });
});
