import * as os from 'node:os';
import { runToCompletion } from '../infrastructure/process/runner';
import type { LaunchSpec } from '../infrastructure/process/resolve';
import type { AgentEvent, ProviderCapabilities, ProviderStatus, SecurityPosture } from '../core/types';
import { BaseAdapter, JsonlParser, num, rec, shorten, str, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

export class CodexParser extends JsonlParser {
  private sawText = false;
  protected handle(o: Record<string, unknown>): AgentEvent[] {
    const type = str(o.type);
    switch (type) {
      case 'thread.started':
        return [{ kind: 'session', sessionId: str(o.thread_id) ?? '' }];
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.item(type, rec(o.item) ?? {});
      case 'turn.completed': {
        const u = rec(o.usage) ?? {};
        const input = num(u.input_tokens);
        const output = num(u.output_tokens);
        return [
          {
            kind: 'usage',
            usage: {
              inputTokens: input,
              outputTokens: output,
              cachedTokens: num(u.cached_input_tokens),
              totalTokens: input !== undefined && output !== undefined ? input + output : undefined,
              source: 'provider',
            },
          },
          { kind: 'done', ok: true },
        ];
      }
      case 'turn.failed':
        return [
          { kind: 'error', message: str(rec(o.error)?.message) ?? 'Codex reported a failed turn.' },
          { kind: 'done', ok: false },
        ];
      case 'error':
        // Codex emits non-fatal "Reconnecting..." errors; a fatal one is followed by turn.failed.
        return [{ kind: 'warning', message: str(o.message) ?? 'Codex reported an error.' }];
      default:
        return [];
    }
  }

  private item(phase: string, item: Record<string, unknown>): AgentEvent[] {
    const t = str(item.type) ?? '';
    const id = str(item.id) ?? '';
    if (t === 'agent_message') {
      if (phase !== 'item.completed' || typeof item.text !== 'string') return [];
      this.sawText = true;
      return [{ kind: 'text-block', text: item.text }];
    }
    if (t === 'reasoning') return []; // reasoning summaries are not shown
    if (t === 'error') return [{ kind: 'warning', message: str(item.message) ?? 'Codex item error' }];
    const status = phase === 'item.completed' ? (str(item.status) === 'failed' ? 'failed' : 'completed') : 'started';
    const summary = str(item.command) ?? str(item.query) ?? str(item.tool) ?? undefined;
    return [{ kind: 'tool', id, name: t || 'tool', status, summary: summary ? shorten(summary, 140) : undefined }];
  }
  protected override finish(): AgentEvent[] {
    return [];
  }
}

export class CodexAdapter extends BaseAdapter {
  private modelCache: { at: number; value: ProviderStatus['models'] } | undefined;

  /** Reads the local model catalog with "codex debug models" (JSON, no prompt is sent). Only entries Codex itself marks as listed are offered. */
  override async listModels(launch?: LaunchSpec): Promise<ProviderStatus['models']> {
    if (!launch) return { supported: false, list: [], note: 'Install the CLI first.' };
    if (this.modelCache && Date.now() - this.modelCache.at < 10 * 60_000) return this.modelCache.value;
    const fallback = { supported: false, list: [] as string[], note: 'Could not read the model list from "codex debug models". Type a model name or leave it empty for the CLI default.' };
    const r = await runToCompletion({ launch, args: ['debug', 'models'], cwd: os.tmpdir() }, 30000);
    let value = fallback;
    try {
      const parsed = JSON.parse(r.stdout) as unknown;
      const arr = Array.isArray(parsed) ? parsed : (rec(parsed)?.models as unknown);
      const list = (Array.isArray(arr) ? arr : [])
        .map((m) => rec(m))
        .filter((m) => m && str(m.visibility) === 'list' && str(m.slug))
        .map((m) => str(m!.slug)!);
      if (list.length) value = { supported: true, list, note: 'Read from "codex debug models" (models Codex marks as listed). Your account may not have access to all of them.' };
    } catch {
      /* keep the fallback */
    }
    if (value.supported) this.modelCache = { at: Date.now(), value };
    return value;
  }

  readonly id = 'codex';
  readonly displayName = 'OpenAI Codex';
  readonly commandName = 'codex';
  readonly docsUrl = 'https://developers.openai.com/codex/cli/';
  readonly installHint = 'Install Codex CLI: npm install -g @openai/codex';
  readonly loginHint = 'Run "codex login" in a terminal.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'item',
      structuredEvents: true,
      resume: true,
      noTools: 'none',
      readOnly: 'verified',
      workspaceWrite: 'documented',
      usage: true,
      cost: false,
      modelList: false,
      stdinPrompt: true,
      notes: [
        'codex exec --json reports whole messages as they finish, not token deltas.',
        'There is no flag that disables Codex tools. Compare runs use -s read-only inside an empty scratch folder.',
        'Verified on Windows (Codex 0.173.0): in read-only mode a file write was rejected, and shell commands were rejected "by policy", so Codex cannot read the workspace in this setup. Use Explicit context for Codex.',
        'Reasoning output is not shown.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    const sandbox = input.access === 'workspace-write' ? 'workspace-write' : 'read-only';
    const enforced = [`sandbox: ${sandbox}`, 'user config.toml ignored (--ignore-user-config): no user MCP servers or profiles', 'session not stored on disk (--ephemeral)'];
    const notEnforced: string[] = [];
    if (input.access === 'no-tools')
      notEnforced.push(
        'The shell tool cannot be switched off; the agent may try commands. The read-only sandbox blocks writes.',
        'Files outside the scratch working folder may still be readable by the sandbox.',
      );
    if (input.access === 'read-only') notEnforced.push('On Windows the read-only sandbox rejected shell commands in testing, so workspace files may not be readable.');
    if (input.access === 'workspace-write') notEnforced.push('workspace-write allows edits and commands inside the worktree; network access follows the Codex sandbox defaults.');
    const args: string[] = ['exec'];
    if (input.resumeSessionId) {
      args.push('resume', '--json', '--skip-git-repo-check', '--ignore-user-config');
      if (!input.persistSession) args.push('--ephemeral');
      args.push('-c', `sandbox_mode="${sandbox}"`);
      if (input.model) args.push('-m', input.model);
      args.push(input.resumeSessionId, '-');
    } else {
      args.push('--json', '--skip-git-repo-check', '--ignore-user-config', '-s', sandbox);
      if (!input.persistSession) args.push('--ephemeral');
      if (input.model) args.push('-m', input.model);
      args.push('-');
    }
    const security: SecurityPosture = { access: input.access, enforced, notEnforced, approvalsBypassed: false };
    return { args, stdin: input.prompt, env: {}, security, transformations: [], displayArgs: args };
  }

  createParser(): OutputParser {
    return new CodexParser();
  }

  override async getAuthenticationStatus(launch: LaunchSpec): Promise<ProviderStatus['auth']> {
    const r = await runToCompletion({ launch, args: ['login', 'status'], cwd: os.tmpdir() }, 20000);
    const text = (r.stdout + r.stderr).trim();
    if (r.exitCode === 0 && /logged in/i.test(text))
      return {
        state: 'authenticated',
        detail:
          text
            .split('\n')
            .find((l) => /logged in/i.test(l))
            ?.trim() ?? 'Logged in.',
      };
    if (/not logged in/i.test(text) || r.exitCode === 1) return { state: 'unauthenticated', detail: shorten(text || 'Not logged in.') };
    return { state: 'unknown', detail: 'Could not read "codex login status".' };
  }
}
