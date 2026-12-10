import type { ProviderCapabilities, SecurityPosture } from '../core/types';
import type { LaunchSpec } from '../infrastructure/process/resolve';
import { runToCompletion } from '../infrastructure/process/runner';
import * as os from 'node:os';
import type { AdapterContext } from './base';
import type { ProviderStatus } from '../core/types';
import { BaseAdapter, PlainTextParser, UnsupportedError, type ExecInput, type ExecutionRequest, type OutputParser } from './base';

export const COPILOT_MAX_PROMPT_CHARS = 28000;

export class CopilotAdapter extends BaseAdapter {
  readonly id = 'copilot';
  readonly displayName = 'GitHub Copilot CLI';
  readonly commandName = 'copilot';
  readonly docsUrl = 'https://docs.github.com/copilot/how-tos/copilot-cli';
  readonly installHint = 'Install Copilot CLI: npm install -g @github/copilot';
  readonly loginHint = 'Run "copilot login" in a terminal and finish the browser sign-in (a GitHub account with Copilot is needed). Or set COPILOT_GITHUB_TOKEN / GH_TOKEN.';

  getCapabilities(): ProviderCapabilities {
    return {
      streaming: 'none',
      structuredEvents: false,
      resume: false,
      noTools: 'documented',
      readOnly: 'documented',
      workspaceWrite: 'none',
      usage: false,
      cost: false,
      modelList: true,
      stdinPrompt: false,
      maxPromptChars: COPILOT_MAX_PROMPT_CHARS,
      notes: [
        'Non-interactive mode requires --allow-all-tools, so safety comes from --available-tools / --deny-tool, which are documented but could not be exercised here: Copilot CLI is installed but not signed in.',
        'Live check: a run without sign-in fails with "No authentication information found" and the adapter reports it as an authentication problem.',
        'The prompt travels on the command line (-p), so it is limited to about 28,000 characters.',
        'Output is plain text (-s). The JSON output format was not verified, so no token, cost or tool data is shown.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    if (input.prompt.length > COPILOT_MAX_PROMPT_CHARS) {
      throw new UnsupportedError(
        `Copilot CLI takes the prompt on the command line. This prompt has ${input.prompt.length} characters; the limit here is ${COPILOT_MAX_PROMPT_CHARS}. Attach less context or use another provider.`,
      );
    }
    if (input.access === 'workspace-write' && !input.allowUnrestricted) {
      throw new UnsupportedError('Copilot CLI cannot run non-interactively with limited write access. Implementation mode needs the setting aiCompareStudio.security.allowUnrestrictedAgents.');
    }
    const args = ['-s', '--no-ask-user', '--no-custom-instructions', '--disable-builtin-mcps', '--no-auto-update', '--stream', 'off', '--allow-all-tools'];
    const enforced: string[] = ['--no-custom-instructions and no built-in MCP servers'];
    const notEnforced: string[] = ['--allow-all-tools is required by non-interactive mode; limits come from the deny/available lists below.'];
    let access: SecurityPosture['access'] = input.access;
    if (input.access === 'no-tools') {
      args.push('--available-tools', '', '--deny-tool', 'shell', '--deny-tool', 'write', '--disallow-temp-dir');
      enforced.push('--available-tools "" and deny shell/write');
    } else if (input.access === 'read-only') {
      args.push('--deny-tool', 'shell', '--deny-tool', 'write');
      enforced.push('shell and write tools denied');
      notEnforced.push('Read tools and URL access are not restricted.');
    } else {
      access = 'unrestricted';
      notEnforced.push('All tools are approved. Use only inside an isolated worktree.');
    }
    if (input.model) args.push('--model', input.model);
    args.push('-p', input.prompt);
    const display = [...args.slice(0, -1), '<prompt>'];
    return {
      args,
      env: {},
      security: { access, enforced, notEnforced, approvalsBypassed: access === 'unrestricted' },
      transformations: ['Prompt sent in the -p argument (no stdin support).'],
      displayArgs: display,
    };
  }

  createParser(): OutputParser {
    return new PlainTextParser();
  }

  override async getAuthenticationStatus(_l: LaunchSpec, ctx?: AdapterContext): Promise<ProviderStatus['auth']> {
    const env = ctx?.env ?? process.env;
    if (env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN) return { state: 'authenticated', detail: 'A token is present in the environment (value not read).' };
    return { state: 'unknown', detail: 'Copilot keeps its sign-in in the system credential store, which this extension does not read. It is confirmed by a successful run or "Test connection".' };
  }

  override async listModels(launch?: LaunchSpec): Promise<ProviderStatus['models']> {
    if (!launch) return { supported: false, list: [], note: 'Install the CLI first.' };
    const r = await runToCompletion({ launch, args: ['--help'], cwd: os.tmpdir() }, 20000);
    const m = /--model <model>[\s\S]*?\(choices:\s*([\s\S]*?)\)/.exec(r.stdout);
    const list = m?.[1] ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]!) : [];
    return { supported: list.length > 0, list, note: 'Read from "copilot --help".' };
  }
}
