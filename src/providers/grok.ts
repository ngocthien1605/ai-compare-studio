import type { ProviderCapabilities, ProviderStatus, SecurityPosture, AgentEvent } from '../core/types';
import type { LaunchSpec } from '../infrastructure/process/resolve';
import { runToCompletion } from '../infrastructure/process/runner';
import * as os from 'node:os';
import type { AdapterContext } from './base';
import { BaseAdapter, JsonlParser, num, rec, shorten, str, UnsupportedError, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

/** Tools that only read. These names are the ones "grok --output-format streaming-json" reports (checked with Grok CLI 2.0.15). */
const READ_TOOLS = 'read_file,list_dir,grep,glob';
/** Tools that write files or run commands. They are also denied by rule, as a second layer. */
const WRITE_TOOLS = ['write', 'search_replace', 'run_terminal_command'];

/**
 * Output of "grok -p --output-format streaming-json": one JSON object per line.
 * text (answer deltas), thought (reasoning, not shown), tool_call / tool_call_update, usage (zeros while running),
 * end (stop reason, session id and the token totals), error.
 */
export class GrokParser extends JsonlParser {
  private readonly toolNames = new Map<string, string>();
  private sawText = false;
  private toolSinceText = false;
  private ended = false;
  protected handle(o: Record<string, unknown>): AgentEvent[] {
    switch (str(o.type)) {
      case 'text': {
        const data = str(o.data);
        if (!data) return [];
        // Grok writes a short note before each tool call. Keep the notes and the final answer apart.
        const gap = this.toolSinceText && this.sawText ? '\n\n' : '';
        this.sawText = true;
        this.toolSinceText = false;
        return [{ kind: 'text-delta', text: gap + data }];
      }
      case 'tool_call': {
        const id = str(o.toolCallId) ?? '';
        const name = str(o.toolName) ?? str(o.title) ?? 'tool';
        this.toolNames.set(id, name);
        this.toolSinceText = true;
        const args = rec(o.rawInput);
        const first = args ? Object.values(args).find((v) => typeof v === 'string') : undefined;
        return [{ kind: 'tool', id, name, status: 'started', summary: typeof first === 'string' ? shorten(first, 140) : undefined }];
      }
      case 'tool_call_update': {
        const id = str(o.toolCallId) ?? '';
        const status = str(o.status);
        if (status !== 'completed' && status !== 'failed') return [];
        return [{ kind: 'tool', id, name: this.toolNames.get(id) ?? 'tool', status }];
      }
      case 'error':
        return [{ kind: 'error', message: shorten(str(o.message) ?? 'Grok reported an error.', 400) }];
      case 'end': {
        if (this.ended) return [];
        this.ended = true;
        const out: AgentEvent[] = [];
        const sid = str(o.sessionId);
        if (sid) out.push({ kind: 'session', sessionId: sid });
        const u = rec(o.usage);
        if (u) {
          out.push({
            kind: 'usage',
            usage: {
              inputTokens: num(u.input_tokens),
              outputTokens: num(u.output_tokens),
              cachedTokens: num(u.cache_read_input_tokens),
              totalTokens: num(u.total_tokens),
              source: 'provider',
              costNote: 'Grok reports tokens only; no cost figure.',
            },
          });
        }
        const stop = str(o.stopReason);
        const ok = stop === undefined || stop === 'end_turn';
        if (!ok) out.push({ kind: 'error', message: `Grok stopped early (${stop}).` });
        out.push({ kind: 'done', ok });
        return out;
      }
      default:
        return []; // available_commands, thought, interim usage
    }
  }
}

export class GrokAdapter extends BaseAdapter {
  readonly id = 'grok';
  readonly displayName = 'Grok CLI';
  readonly commandName = 'grok';
  readonly docsUrl = 'https://docs.x.ai';
  readonly installHint = 'Install the Grok CLI (Grok Build) and make sure "grok" is on your PATH. The installer puts it in ~/.grok/bin.';
  readonly loginHint = 'Run "grok login" in a terminal (or "grok login --device-code"). Or set XAI_API_KEY.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'delta',
      structuredEvents: true,
      resume: false,
      noTools: 'documented',
      readOnly: 'verified',
      workspaceWrite: 'none',
      usage: true,
      cost: false,
      modelList: true,
      stdinPrompt: true,
      notes: [
        'Checked live with Grok CLI 2.0.15 (signed in through cursor.com): answers, token totals, tool events, and a refused write and shell command in read-only mode.',
        'Read-only uses a tool allow-list (read_file, list_dir, grep, glob) plus deny rules for write, search_replace and run_terminal_command. Both layers blocked a write and a shell command in testing.',
        'There is no flag that turns every tool off. "No tools" keeps only todo_write (a task list, no file or shell access) and denies the rest. search_tool and use_tool, which reach MCP servers, are not removed.',
        'Headless Grok approves every tool call it is allowed, and the sandbox option does nothing on Windows ("no sandbox enforcement for this platform"). Implementation mode is blocked unless you enable security.allowUnrestrictedAgents.',
        'Tokens are reported, cost is not. Which backend answers depends on how you signed in (xAI, or Cursor): check "grok whoami" and "grok models".',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    // --no-memory: nothing is written to Grok's cross-session memory. --no-subagents: one agent per run.
    const args = ['-p', '--output-format', 'streaming-json', '--no-memory', '--no-subagents'];
    const enforced: string[] = ['--no-memory (no cross-session memory)', '--no-subagents'];
    const notEnforced: string[] = [
      'No sandbox: on Windows Grok reports "no sandbox enforcement for this platform"; it was not tried on other systems.',
      'search_tool and use_tool (MCP access) are not removed by --tools.',
      'Grok sessions are saved under ~/.grok (no flag to stop that was found).',
    ];
    let access: SecurityPosture['access'] = input.access;
    if (input.access === 'no-tools') {
      args.push('--tools', 'todo_write', '--disable-web-search');
      for (const t of [...WRITE_TOOLS, 'read_file']) args.push('--deny', t);
      enforced.push('tool allow-list reduced to todo_write; read, write and shell denied; web search and fetch off');
    } else if (input.access === 'read-only') {
      args.push('--tools', READ_TOOLS, '--disable-web-search');
      for (const t of WRITE_TOOLS) args.push('--deny', t);
      enforced.push('tool allow-list: ' + READ_TOOLS.replace(/,/g, ', '), 'write, search_replace and run_terminal_command denied by rule', 'web search and fetch off');
      notEnforced.push('Reads are not limited to the working folder (not verified either way).');
    } else {
      if (!input.allowUnrestricted) throw new UnsupportedError('Grok CLI has no working sandbox, so implementation mode needs the setting aiCompareStudio.security.allowUnrestrictedAgents.');
      access = 'unrestricted';
      notEnforced.push('Every tool is allowed, including shell commands. Use only inside an isolated worktree.');
    }
    if (input.model) args.push('--model', input.model);
    // The prompt travels on stdin, so it has no length limit.
    return {
      args,
      stdin: input.prompt,
      env: {},
      security: { access, enforced, notEnforced, approvalsBypassed: access === 'unrestricted' },
      transformations: [],
      displayArgs: args,
    };
  }

  createParser(): OutputParser {
    return new GrokParser();
  }

  override async getAuthenticationStatus(launch: LaunchSpec, ctx?: AdapterContext): Promise<ProviderStatus['auth']> {
    const env = ctx?.env ?? process.env;
    // "grok whoami" prints the account e-mail. Only the yes/no part is kept.
    const r = await runToCompletion({ launch, args: ['whoami'], cwd: os.tmpdir() }, 20000);
    const text = (r.stdout + r.stderr).trim();
    if (/not (?:logged|signed) in/i.test(text)) {
      if (env.XAI_API_KEY) return { state: 'authenticated', detail: 'XAI_API_KEY is set in the environment (value not read).' };
      return { state: 'unauthenticated', detail: 'Not logged in.' };
    }
    if (r.exitCode === 0 && /logged in/i.test(text)) return { state: 'authenticated', detail: 'Logged in (account not shown here).' };
    return { state: 'unknown', detail: 'Could not read "grok whoami".' };
  }

  override async listModels(launch?: LaunchSpec): Promise<ProviderStatus['models']> {
    if (!launch) return { supported: false, list: [], note: 'Install the CLI first.' };
    const r = await runToCompletion({ launch, args: ['models'], cwd: os.tmpdir() }, 30000);
    const list = [...r.stdout.matchAll(/^\s*[-*]\s+([\w][\w.:/-]*)/gm)].map((m) => m[1]!).filter((id) => id !== 'default');
    return { supported: list.length > 0, list, note: 'Read from "grok models". Variants such as grok-4.7-high also work.' };
  }
}
