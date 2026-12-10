import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentEvent, ProviderCapabilities, ProviderStatus, SecurityPosture } from '../core/types';
import type { AdapterContext } from './base';
import type { LaunchSpec } from '../infrastructure/process/resolve';
import { BaseAdapter, JsonlParser, num, rec, shorten, str, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

/** Event shapes: packages/core/src/output/types.ts in google-gemini/gemini-cli (init, message, tool_use, tool_result, error, result). */
export class GeminiParser extends JsonlParser {
  protected handle(o: Record<string, unknown>): AgentEvent[] {
    switch (str(o.type)) {
      case 'init':
        return [{ kind: 'session', sessionId: str(o.session_id) ?? '', model: str(o.model) }];
      case 'message': {
        if (o.role !== 'assistant' || typeof o.content !== 'string') return [];
        return [o.delta === true ? { kind: 'text-delta', text: o.content } : { kind: 'text-block', text: o.content }];
      }
      case 'tool_use': {
        const params = rec(o.parameters);
        const first = params ? Object.values(params).find((v) => typeof v === 'string') : undefined;
        return [{ kind: 'tool', id: str(o.tool_id) ?? '', name: str(o.tool_name) ?? 'tool', status: 'started', summary: typeof first === 'string' ? shorten(first, 140) : undefined }];
      }
      case 'tool_result':
        return [{ kind: 'tool', id: str(o.tool_id) ?? '', name: '', status: o.status === 'error' ? 'failed' : 'completed' }];
      case 'error':
        return [o.severity === 'error' ? { kind: 'error', message: str(o.message) ?? 'Gemini error' } : { kind: 'warning', message: str(o.message) ?? 'Gemini warning' }];
      case 'result': {
        const out: AgentEvent[] = [];
        const s = rec(o.stats);
        if (s) {
          out.push({
            kind: 'usage',
            usage: {
              inputTokens: num(s.input_tokens),
              outputTokens: num(s.output_tokens),
              cachedTokens: num(s.cached),
              totalTokens: num(s.total_tokens),
              durationMs: num(s.duration_ms),
              source: 'provider',
            },
          });
        }
        if (o.status === 'error') out.push({ kind: 'error', message: str(rec(o.error)?.message) ?? 'Gemini reported an error.' });
        out.push({ kind: 'done', ok: o.status !== 'error' });
        return out;
      }
      default:
        return [];
    }
  }
}

export class GeminiAdapter extends BaseAdapter {
  readonly id = 'gemini';
  readonly displayName = 'Gemini CLI';
  readonly commandName = 'gemini';
  readonly docsUrl = 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md';
  readonly installHint = 'Install Gemini CLI: npm install -g @google/gemini-cli';
  readonly loginHint = 'Run "gemini" once in a terminal and choose a sign-in method, or set GEMINI_API_KEY.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'delta',
      structuredEvents: true,
      resume: false,
      noTools: 'none',
      readOnly: 'documented',
      workspaceWrite: 'documented',
      usage: true,
      cost: false,
      modelList: false,
      stdinPrompt: true,
      notes: [
        'Built from the official headless documentation and the open-source event definitions. Gemini CLI is not installed on this machine, so it has not been run live.',
        "--approval-mode plan is Gemini's read-only mode. There is no documented flag that removes all tools.",
        'Resume uses session index numbers, not stable ids, so the extension does not resume Gemini sessions.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    const args = ['--output-format', 'stream-json', '-p', 'Follow the instructions provided on standard input.'];
    const enforced: string[] = [];
    const notEnforced: string[] = [];
    const access: SecurityPosture['access'] = input.access;
    if (input.access === 'workspace-write') {
      args.push('--approval-mode', 'auto_edit');
      enforced.push('--approval-mode auto_edit: edits auto-approved, other tools still need approval (denied in headless mode)');
      notEnforced.push('No OS sandbox unless you enable Gemini sandboxing (-s) yourself.');
    } else {
      args.push('--approval-mode', 'plan');
      enforced.push('--approval-mode plan: read-only planning mode');
      notEnforced.push('Tools are not removed, they are limited by plan mode.');
      if (input.access === 'no-tools') notEnforced.push('Cannot guarantee that no tools are used.');
    }
    if (input.model) args.push('-m', input.model);
    const security: SecurityPosture = { access, enforced, notEnforced, approvalsBypassed: false };
    return { args, stdin: input.prompt, env: {}, security, transformations: ['Short instruction passed with -p; full prompt sent on stdin.'], displayArgs: args };
  }

  createParser(): OutputParser {
    return new GeminiParser();
  }

  override async getAuthenticationStatus(_l: LaunchSpec, ctx?: AdapterContext): Promise<ProviderStatus['auth']> {
    const env = ctx?.env ?? process.env;
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI)
      return { state: 'authenticated', detail: 'An API key or Vertex setting is present in the environment (value not read).' };
    const creds = path.join(os.homedir(), '.gemini', 'oauth_creds.json');
    if (fs.existsSync(creds)) return { state: 'unknown', detail: 'A cached Google sign-in exists (file presence only; contents are never read).' };
    return { state: 'unauthenticated', detail: 'No API key and no cached sign-in found.' };
  }
}
