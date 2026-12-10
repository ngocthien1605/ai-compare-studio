import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeParser } from '../../src/providers/claude';
import { CodexParser } from '../../src/providers/codex';
import { GeminiParser } from '../../src/providers/gemini';
import { PiParser } from '../../src/providers/pi';
import { LineSplitter } from '../../src/infrastructure/process/runner';
import type { AgentEvent } from '../../src/core/types';
import type { OutputParser } from '../../src/providers/base';

const fx = (n: string) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', n), 'utf8');
function run(p: OutputParser, text: string, chunk = 17): AgentEvent[] {
  // Feed in awkward chunk sizes to prove that lines split across reads are handled.
  const ev: AgentEvent[] = [];
  for (let i = 0; i < text.length; i += chunk) ev.push(...p.feed(text.slice(i, i + chunk)));
  ev.push(...p.end());
  return ev;
}
const text = (ev: AgentEvent[]) =>
  ev
    .filter((e) => e.kind === 'text-delta' || e.kind === 'text-block')
    .map((e) => (e as { text: string }).text)
    .join('');

describe('ClaudeParser (real captured output)', () => {
  it('streams text deltas, session id, usage and a done event', () => {
    const ev = run(new ClaudeParser(), fx('claude-pong.jsonl'));
    expect(text(ev)).toBe('pong');
    expect(ev.find((e) => e.kind === 'session')).toMatchObject({ kind: 'session', model: 'claude-sonnet-5-5' });
    const usage = ev.find((e) => e.kind === 'usage');
    expect(usage).toMatchObject({ kind: 'usage', usage: { outputTokens: 4, source: 'provider' } });
    expect(ev.at(-1)).toEqual({ kind: 'done', ok: true });
    expect(ev.some((e) => e.kind === 'error')).toBe(false);
  });
  it('reports tool activity and joins text before and after a tool call', () => {
    const ev = run(new ClaudeParser(), fx('claude-read-tool.jsonl'));
    const tools = ev.filter((e) => e.kind === 'tool');
    expect(tools.some((t) => t.kind === 'tool' && t.name === 'Read' && t.status === 'started')).toBe(true);
    expect(tools.some((t) => t.kind === 'tool' && t.status === 'completed')).toBe(true);
    expect(text(ev)).toContain('PELICAN');
  });
  it('turns an error result into an error event', () => {
    const line = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Credit balance too low', session_id: 's' });
    const ev = run(new ClaudeParser(), line + '\n');
    expect(ev).toContainEqual({ kind: 'error', message: 'Credit balance too low' });
  });
  it('never exposes thinking deltas', () => {
    const line = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret reasoning' } } });
    expect(text(run(new ClaudeParser(), line + '\n'))).toBe('');
  });
  it('survives garbage lines with a warning', () => {
    const ev = run(new ClaudeParser(), 'not json\n{"type":"unknown"}\n');
    expect(ev[0]).toMatchObject({ kind: 'warning' });
  });
});

describe('CodexParser (real captured output)', () => {
  it('maps messages, thread id and usage', () => {
    const ev = run(new CodexParser(), fx('codex-pong.jsonl'));
    expect(text(ev)).toBe('pong');
    expect(ev[0]).toMatchObject({ kind: 'session' });
    expect(ev.find((e) => e.kind === 'usage')).toMatchObject({ usage: { inputTokens: 14220, outputTokens: 5, cachedTokens: 11008 } });
  });
  it('reports several agent messages as separate blocks', () => {
    const ev = run(new CodexParser(), fx('codex-blocked-tool.jsonl'));
    expect(ev.filter((e) => e.kind === 'text-block')).toHaveLength(2);
  });
  it('treats a Codex "error" event as a warning and turn.failed as an error', () => {
    const ev = run(new CodexParser(), '{"type":"error","message":"Reconnecting 1/5"}\n{"type":"turn.failed","error":{"message":"quota"}}\n');
    expect(ev[0]).toMatchObject({ kind: 'warning' });
    expect(ev).toContainEqual({ kind: 'error', message: 'quota' });
  });
  it('ignores reasoning items', () => {
    const l = '{"type":"item.completed","item":{"id":"r","type":"reasoning","text":"private"}}\n';
    expect(run(new CodexParser(), l)).toEqual([]);
  });
});

// The Gemini and PI fixtures below are written from the official documentation (event type definitions), not captured from a live run.
describe('GeminiParser (documented schema)', () => {
  const lines =
    [
      { type: 'init', timestamp: 't', session_id: 'g1', model: 'gemini-x' },
      { type: 'message', timestamp: 't', role: 'user', content: 'hi' },
      { type: 'message', timestamp: 't', role: 'assistant', content: 'Hel', delta: true },
      { type: 'message', timestamp: 't', role: 'assistant', content: 'lo', delta: true },
      { type: 'tool_use', timestamp: 't', tool_name: 'read_file', tool_id: 't1', parameters: { path: 'a.ts' } },
      { type: 'tool_result', timestamp: 't', tool_id: 't1', status: 'success' },
      { type: 'result', timestamp: 't', status: 'success', stats: { total_tokens: 10, input_tokens: 6, output_tokens: 4, cached: 0, input: 6, duration_ms: 5, tool_calls: 1, models: {} } },
    ]
      .map((o) => JSON.stringify(o))
      .join('\n') + '\n';
  it('parses deltas, tools and result stats and ignores the echoed user message', () => {
    const ev = run(new GeminiParser(), lines);
    expect(text(ev)).toBe('Hello');
    expect(ev.find((e) => e.kind === 'tool' && e.status === 'started')).toMatchObject({ name: 'read_file', summary: 'a.ts' });
    expect(ev.find((e) => e.kind === 'usage')).toMatchObject({ usage: { totalTokens: 10, outputTokens: 4 } });
  });
  it('reports a failed result', () => {
    const ev = run(new GeminiParser(), JSON.stringify({ type: 'result', status: 'error', error: { type: 'x', message: 'quota exceeded' } }) + '\n');
    expect(ev).toContainEqual({ kind: 'error', message: 'quota exceeded' });
  });
});

describe('PiParser (documented schema)', () => {
  const lines =
    [
      { type: 'session', version: 3, id: 'p1', cwd: '/x' },
      { type: 'message_update', usage: { input: 10, output: 2, cacheRead: 0, totalTokens: 12, cost: { total: 0.001 } }, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hi' } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'hidden' } },
      { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'read', args: { path: 'a.ts' } },
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'read', isError: false },
      { type: 'agent_settled', aborted: false },
    ]
      .map((o) => JSON.stringify(o))
      .join('\n') + '\n';
  it('parses deltas, tools and cumulative usage without thinking text', () => {
    const ev = run(new PiParser(), lines);
    expect(text(ev)).toBe('Hi');
    expect(ev.find((e) => e.kind === 'usage')).toMatchObject({ usage: { totalTokens: 12, costUsd: 0.001 } });
    expect(JSON.stringify(ev)).not.toContain('hidden');
  });
});

describe('LineSplitter', () => {
  it('splits on LF only and keeps U+2028 inside the line', () => {
    const s = new LineSplitter();
    expect(s.push('a\u{2028}b\r\nc')).toEqual(['a\u{2028}b']);
    expect(s.flush()).toEqual(['c']);
  });
});
