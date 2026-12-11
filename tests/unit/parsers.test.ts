import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeParser } from '../../src/providers/claude';
import { CodexParser } from '../../src/providers/codex';
import { PiParser } from '../../src/providers/pi';
import { GrokParser } from '../../src/providers/grok';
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

// The PI fixture below is written from the official documentation (event type definitions). Its live behaviour was checked with PI 1.9.1.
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

// Grok fixtures are real "grok -p --output-format streaming-json" output (Grok CLI 2.0.15), with the skill list and the folder name removed.
describe('GrokParser (real captured output)', () => {
  it('streams the answer and reports token totals, session id and done', () => {
    const ev = run(new GrokParser(), fx('grok-notools.jsonl'));
    expect(text(ev)).toBe('pong');
    expect(ev.find((e) => e.kind === 'session')).toMatchObject({ sessionId: 'b88e4141-9107-46af-8504-4de4f2e49945' });
    expect(ev.find((e) => e.kind === 'usage')).toMatchObject({ usage: { inputTokens: 15218, outputTokens: 30, cachedTokens: 2560, totalTokens: 17808 } });
    expect(ev.at(-1)).toEqual({ kind: 'done', ok: true });
    expect(ev.filter((e) => e.kind === 'usage')).toHaveLength(1); // the zero-valued interim usage lines are ignored
  });
  it('reports tool calls and keeps text before and after a tool call apart', () => {
    const ev = run(new GrokParser(), fx('grok-readonly.jsonl'));
    const tools = ev.filter((e) => e.kind === 'tool');
    expect(tools.map((t) => (t as { name: string }).name)).toContain('read_file');
    expect(tools.some((t) => (t as { status: string }).status === 'completed')).toBe(true);
    expect(text(ev)).toMatch(/blocked\.\n\nThe secret word/);
    expect(text(ev)).toContain('PELICAN-7788');
  });
  it('turns an error line into an error event and a non-final stop reason into a failed run', () => {
    const ev = run(new GrokParser(), '{"type":"error","message":"Not signed in. Run grok login"}\n{"type":"end","stopReason":"cancelled","usage":{"total_tokens":1}}\n');
    expect(ev).toContainEqual({ kind: 'error', message: 'Not signed in. Run grok login' });
    expect(ev.at(-1)).toEqual({ kind: 'done', ok: false });
  });
});

describe('LineSplitter', () => {
  it('splits on LF only and keeps U+2028 inside the line', () => {
    const s = new LineSplitter();
    expect(s.push('a\u{2028}b\r\nc')).toEqual(['a\u{2028}b']);
    expect(s.flush()).toEqual(['c']);
  });
});
