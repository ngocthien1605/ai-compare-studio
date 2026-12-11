import type { AgentEvent, ProviderCapabilities, SecurityPosture } from '../core/types';
import { BaseAdapter, JsonlParser, num, rec, shorten, str, UnsupportedError, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

/** Event shapes from pi docs/json.md (session header, message_update, tool_execution_*, agent_settled). */
export class PiParser extends JsonlParser {
  private lastUsage: Record<string, unknown> | undefined;
  private reportedUsage = false;
  protected handle(o: Record<string, unknown>): AgentEvent[] {
    switch (str(o.type)) {
      case 'session':
        return [{ kind: 'session', sessionId: str(o.id) ?? '' }];
      case 'message_update': {
        if (rec(o.usage)) this.lastUsage = rec(o.usage);
        const ev = rec(o.assistantMessageEvent) ?? {};
        if (ev.type === 'text_delta' && typeof ev.delta === 'string') return [{ kind: 'text-delta', text: ev.delta }];
        if (ev.type === 'error') return [{ kind: 'error', message: shorten(JSON.stringify(ev.error ?? ev.reason ?? 'Pi stream error'), 300) }];
        return []; // thinking_* events are not shown
      }
      case 'message_end': {
        const m = rec(o.message);
        if (m?.role === 'assistant' && m.stopReason === 'error') return [{ kind: 'error', message: str(m.errorMessage) ?? 'Pi reported an error.' }];
        return [];
      }
      case 'tool_execution_start': {
        const args = rec(o.args);
        const first = args ? Object.values(args).find((v) => typeof v === 'string') : undefined;
        return [{ kind: 'tool', id: str(o.toolCallId) ?? '', name: str(o.toolName) ?? 'tool', status: 'started', summary: typeof first === 'string' ? shorten(first, 140) : undefined }];
      }
      case 'tool_execution_end':
        return [{ kind: 'tool', id: str(o.toolCallId) ?? '', name: str(o.toolName) ?? '', status: o.isError === true ? 'failed' : 'completed' }];
      case 'agent_settled':
        return [...this.usageEvent(), { kind: 'done', ok: o.aborted !== true }];
      default:
        return [];
    }
  }
  private usageEvent(): AgentEvent[] {
    if (!this.lastUsage || this.reportedUsage) return [];
    this.reportedUsage = true;
    const u = this.lastUsage;
    const cost = num(rec(u.cost)?.total);
    return [
      {
        kind: 'usage',
        usage: {
          inputTokens: num(u.input),
          outputTokens: num(u.output),
          cachedTokens: num(u.cacheRead),
          totalTokens: num(u.totalTokens),
          costUsd: cost,
          costNote: cost !== undefined ? 'Reported by PI Agent.' : undefined,
          source: 'provider',
        },
      },
    ];
  }
  protected override finish(): AgentEvent[] {
    return this.usageEvent();
  }
}

export class PiAdapter extends BaseAdapter {
  readonly id = 'pi';
  readonly displayName = 'PI Agent';
  readonly commandName = 'pi';
  readonly docsUrl = 'https://github.com/earendil-works/pi';
  readonly installHint = 'Install PI: npm install -g --ignore-scripts @earendil-works/pi-coding-agent';
  readonly loginHint = 'Run "pi auth login <provider>" or configure a provider key as described in the PI docs.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'delta',
      structuredEvents: true,
      resume: false,
      noTools: 'documented',
      readOnly: 'documented',
      workspaceWrite: 'none',
      usage: true,
      cost: true,
      modelList: false,
      stdinPrompt: true,
      notes: [
        'Built from the official CLI and JSON event docs. Checked live up to the model call (PI 1.9.1): no provider was signed in, so no answer has been produced yet.',
        'PI has no sandbox: edit/write/bash tools run with your user rights. Implementation mode is blocked unless you enable security.allowUnrestrictedAgents.',
        'MCP tools are not removed by --tools; pass --no-mcp yourself in custom configuration if you use PI MCP servers.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    const args = ['--mode', 'json', '--no-session'];
    const enforced: string[] = [];
    const notEnforced: string[] = ['No sandbox: PI runs tools with your user rights.', 'MCP tools configured in PI are not removed by --tools / --no-tools.'];
    let access: SecurityPosture['access'] = input.access;
    if (input.access === 'no-tools') {
      args.push('--no-tools');
      enforced.push('--no-tools: all built-in tools disabled');
    } else if (input.access === 'read-only') {
      args.push('--tools', 'read,grep,find,ls');
      enforced.push('tool allow-list: read, grep, find, ls');
    } else {
      if (!input.allowUnrestricted) throw new UnsupportedError('PI has no sandbox, so implementation mode needs the setting aiCompareStudio.security.allowUnrestrictedAgents.');
      args.push('--tools', 'read,grep,find,ls,edit,write');
      access = 'unrestricted';
      enforced.push('tool allow-list: read, grep, find, ls, edit, write (no bash)');
    }
    if (input.model) args.push('--model', input.model);
    // The prompt is piped on stdin; PI prepends stdin to the message argument.
    args.push('--', 'Follow the instructions above.');
    return {
      args,
      stdin: input.prompt,
      env: {},
      security: { access, enforced, notEnforced, approvalsBypassed: false },
      transformations: ['Short message argument added; full prompt sent on stdin.'],
      displayArgs: args,
    };
  }

  createParser(): OutputParser {
    return new PiParser();
  }
}
