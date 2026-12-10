import * as os from 'node:os';
import { runToCompletion } from '../infrastructure/process/runner';
import type { LaunchSpec } from '../infrastructure/process/resolve';
import type { AgentEvent, ProviderCapabilities, ProviderStatus, SecurityPosture } from '../core/types';
import { BaseAdapter, JsonlParser, num, rec, shorten, str, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

const READ_TOOLS = ['Read', 'Grep', 'Glob'];
export const CLAUDE_IMPLEMENT_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write'];

export class ClaudeParser extends JsonlParser {
  private tools = new Map<number, { id: string; name: string; json: string }>();
  private streamed = new Set<string>();
  private currentMessage = '';
  private sawText = false;
  private lastBlockWasText = false;

  protected handle(o: Record<string, unknown>): AgentEvent[] {
    const type = str(o.type);
    if (type === 'system') {
      if (o.subtype === 'init') return [{ kind: 'session', sessionId: str(o.session_id) ?? '', model: str(o.model) }];
      return [];
    }
    // Sub-agent traffic is not part of the answer.
    if (o.parent_tool_use_id) return [];
    if (type === 'stream_event') return this.streamEvent(rec(o.event) ?? {});
    if (type === 'assistant') return this.assistant(rec(o.message) ?? {});
    if (type === 'user') return this.user(rec(o.message) ?? {});
    if (type === 'result') return this.result(o);
    return [];
  }

  private streamEvent(e: Record<string, unknown>): AgentEvent[] {
    const t = str(e.type);
    if (t === 'message_start') {
      this.currentMessage = str(rec(e.message)?.id) ?? '';
      if (this.currentMessage) this.streamed.add(this.currentMessage);
      return [];
    }
    if (t === 'content_block_start') {
      const block = rec(e.content_block) ?? {};
      const index = num(e.index) ?? 0;
      if (block.type === 'tool_use') {
        const id = str(block.id) ?? `tool-${index}`;
        this.tools.set(index, { id, name: str(block.name) ?? 'tool', json: '' });
        this.lastBlockWasText = false;
        return [{ kind: 'tool', id, name: str(block.name) ?? 'tool', status: 'started' }];
      }
      if (block.type === 'text') {
        const sep: AgentEvent[] = this.sawText ? [{ kind: 'text-delta', text: '\n\n' }] : [];
        this.lastBlockWasText = true;
        return sep;
      }
      return [];
    }
    if (t === 'content_block_delta') {
      const d = rec(e.delta) ?? {};
      if (d.type === 'text_delta' && typeof d.text === 'string') {
        this.sawText = true;
        return [{ kind: 'text-delta', text: d.text }];
      }
      if (d.type === 'input_json_delta') {
        const tool = this.tools.get(num(e.index) ?? -1);
        if (tool && typeof d.partial_json === 'string') tool.json += d.partial_json;
      }
      // thinking_delta is intentionally ignored: reasoning is not shown.
      return [];
    }
    if (t === 'content_block_stop') {
      const index = num(e.index) ?? -1;
      const tool = this.tools.get(index);
      if (tool) {
        this.tools.delete(index);
        return [{ kind: 'tool', id: tool.id, name: tool.name, status: 'started', summary: summarizeInput(tool.name, tool.json) }];
      }
    }
    return [];
  }

  private assistant(m: Record<string, unknown>): AgentEvent[] {
    const id = str(m.id) ?? '';
    const out: AgentEvent[] = [];
    const content = Array.isArray(m.content) ? m.content : [];
    for (const b of content) {
      const block = rec(b);
      if (!block) continue;
      if (block.type === 'text' && typeof block.text === 'string' && !this.streamed.has(id)) {
        this.sawText = true;
        out.push({ kind: 'text-block', text: block.text });
      } else if (block.type === 'tool_use') {
        out.push({ kind: 'tool', id: str(block.id) ?? '', name: str(block.name) ?? 'tool', status: 'started', summary: summarizeInput(str(block.name) ?? '', JSON.stringify(block.input ?? {})) });
      }
    }
    return out;
  }

  private user(m: Record<string, unknown>): AgentEvent[] {
    const out: AgentEvent[] = [];
    const content = Array.isArray(m.content) ? m.content : [];
    for (const b of content) {
      const block = rec(b);
      if (block?.type === 'tool_result') {
        out.push({ kind: 'tool', id: str(block.tool_use_id) ?? '', name: '', status: block.is_error ? 'failed' : 'completed' });
      }
    }
    return out;
  }

  private result(o: Record<string, unknown>): AgentEvent[] {
    const out: AgentEvent[] = [];
    const u = rec(o.usage) ?? {};
    const input = (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0);
    const output = num(u.output_tokens);
    const cost = num(o.total_cost_usd);
    out.push({
      kind: 'usage',
      usage: {
        inputTokens: input,
        outputTokens: output,
        cachedTokens: num(u.cache_read_input_tokens),
        totalTokens: output !== undefined ? input + output : undefined,
        costUsd: cost,
        costNote: cost !== undefined ? 'Reported by Claude Code. On a subscription login this is an API-equivalent estimate, not a charge.' : undefined,
        durationMs: num(o.duration_ms),
        source: 'provider',
      },
    });
    const sid = str(o.session_id);
    if (sid) out.push({ kind: 'session', sessionId: sid });
    const isError = o.is_error === true || (typeof o.subtype === 'string' && o.subtype.startsWith('error'));
    if (isError) out.push({ kind: 'error', message: str(o.result) ?? `Claude Code reported an error (${str(o.subtype) ?? 'unknown'}).` });
    else if (!this.sawText && typeof o.result === 'string' && o.result) out.push({ kind: 'text-final', text: o.result });
    out.push({ kind: 'done', ok: !isError });
    return out;
  }
}

function summarizeInput(name: string, json: string): string | undefined {
  if (!json) return undefined;
  try {
    const i = rec(JSON.parse(json));
    if (!i) return undefined;
    const v = str(i.file_path) ?? str(i.path) ?? str(i.pattern) ?? str(i.command) ?? str(i.url);
    return v ? shorten(`${name}: ${v}`, 140) : undefined;
  } catch {
    return undefined;
  }
}

export class ClaudeAdapter extends BaseAdapter {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  readonly commandName = 'claude';
  readonly docsUrl = 'https://code.claude.com/docs/en/cli-reference';
  readonly installHint = 'Install Claude Code: https://code.claude.com/docs/en/setup';
  readonly loginHint = 'Run "claude auth login" in a terminal.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'delta',
      structuredEvents: true,
      resume: true,
      noTools: 'verified',
      readOnly: 'verified',
      workspaceWrite: 'documented',
      usage: true,
      cost: true,
      modelList: false,
      stdinPrompt: true,
      notes: [
        'Compare runs use --safe-mode: no plugins, hooks, MCP servers or CLAUDE.md are loaded (init reported 0 tools and 0 MCP servers).',
        '--bare is not used because it ignores the claude.ai login.',
        'Cost is an API-equivalent figure reported by the CLI; subscription logins are not billed per call.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--safe-mode'];
    const enforced: string[] = ['--safe-mode: no plugins, hooks, MCP servers or CLAUDE.md'];
    const notEnforced: string[] = [];
    let access: SecurityPosture['access'];
    if (input.access === 'no-tools') {
      args.push('--tools', '', '--permission-mode', 'dontAsk');
      enforced.push('all built-in tools disabled (--tools "")');
      access = 'no-tools';
    } else if (input.access === 'read-only') {
      args.push('--tools', READ_TOOLS.join(','), '--allowedTools', READ_TOOLS.join(','), '--permission-mode', 'dontAsk');
      enforced.push('only Read, Grep and Glob are available', 'anything else is denied (dontAsk)');
      notEnforced.push('Read/Grep/Glob can inspect the working folder; Claude Code applies its own path rules for other folders.');
      access = 'read-only';
    } else {
      const tools = input.allowedTools?.length ? input.allowedTools : CLAUDE_IMPLEMENT_TOOLS;
      args.push('--tools', tools.join(','), '--allowedTools', tools.join(','), '--permission-mode', 'acceptEdits');
      enforced.push(`tools limited to: ${tools.join(', ')}`, 'edits are accepted inside the working folder only');
      notEnforced.push('No OS-level sandbox: file tools are limited by Claude Code permission rules, not by the operating system.');
      access = 'workspace-write';
    }
    if (input.model) args.push('--model', input.model);
    if (input.resumeSessionId) args.push('--resume', input.resumeSessionId);
    else if (!input.persistSession) args.push('--no-session-persistence');
    const display = args.map((a) => (a === '' ? '""' : a));
    return {
      args,
      stdin: input.prompt,
      env: {},
      security: { access, enforced, notEnforced, approvalsBypassed: false },
      transformations: [],
      displayArgs: display,
    };
  }

  createParser(): OutputParser {
    return new ClaudeParser();
  }

  override async getAuthenticationStatus(launch: LaunchSpec): Promise<ProviderStatus['auth']> {
    const r = await runToCompletion({ launch, args: ['auth', 'status'], cwd: os.tmpdir() }, 20000);
    try {
      const j = rec(JSON.parse(r.stdout));
      if (j?.loggedIn === true) {
        const method = str(j.authMethod) ?? 'unknown method';
        const plan = str(j.subscriptionType);
        return { state: 'authenticated', detail: `Signed in (${method}${plan ? ', ' + plan : ''}).` };
      }
      if (j) return { state: 'unauthenticated', detail: 'Not signed in.' };
    } catch {
      /* fall through */
    }
    return { state: 'unknown', detail: 'Could not read "claude auth status".' };
  }

  override async listModels(): Promise<ProviderStatus['models']> {
    return { supported: true, list: ['fable', 'opus', 'sonnet'], note: 'Aliases listed in "claude --help". A full model name also works.' };
  }
}
