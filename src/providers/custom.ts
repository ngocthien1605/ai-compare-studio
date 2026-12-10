import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { AgentEvent, ProviderCapabilities, ProviderStatus } from '../core/types';
import { BaseAdapter, PlainTextParser, UnsupportedError, type ExecInput, type ExecutionRequest, type OutputParser } from './base';
import { LineSplitter } from '../infrastructure/process/runner';
import type { AdapterContext } from './base';

export const CustomAgentSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}$/, 'Use 2-31 lowercase letters, digits or dashes.'),
  displayName: z.string().min(1).max(60),
  /** Full path or a command name on PATH. Never run through a shell. */
  executable: z.string().min(1),
  /** Argument array. Placeholders: {model}, {promptFile}. */
  args: z.array(z.string()).default([]),
  cwdPolicy: z.enum(['workspace', 'scratch', 'worktree']).default('scratch'),
  inputMode: z.enum(['stdin', 'file']).default('stdin'),
  outputMode: z.enum(['text', 'json', 'jsonl']).default('text'),
  /** Dotted path to the answer text inside JSON output, for example "message.content". */
  textPath: z.string().optional(),
  envRefs: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
  timeoutSeconds: z.number().int().min(5).max(3600).optional(),
  supportedModes: z.array(z.enum(['compare', 'implement'])).default(['compare']),
  /** You state that this CLI cannot write files when started this way. The extension cannot verify it. */
  attestedReadOnly: z.boolean().default(false),
});
export type CustomAgentConfig = z.infer<typeof CustomAgentSchema>;

export function parseCustomAgents(raw: unknown): { agents: CustomAgentConfig[]; errors: string[] } {
  const agents: CustomAgentConfig[] = [];
  const errors: string[] = [];
  if (!Array.isArray(raw)) return { agents, errors };
  for (const [i, item] of raw.entries()) {
    const r = CustomAgentSchema.safeParse(item);
    if (r.success) agents.push(r.data);
    else errors.push(`customAgents[${i}]: ${r.error.issues.map((x) => x.path.join('.') + ' ' + x.message).join('; ')}`);
  }
  return { agents, errors };
}

/** Hash of everything that decides what the agent executes. Trust is bound to it, so editing the config revokes trust. */
export function customAgentHash(c: CustomAgentConfig): string {
  return createHash('sha256').update(JSON.stringify(c)).digest('hex').slice(0, 16);
}

export function getPath(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const part of dotted.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) cur = cur[Number(part)];
    else if (typeof cur === 'object') cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

class CustomJsonParser implements OutputParser {
  private buf = '';
  private readonly split = new LineSplitter();
  constructor(
    private readonly mode: 'json' | 'jsonl',
    private readonly textPath: string | undefined,
  ) {}
  feed(chunk: string): AgentEvent[] {
    if (this.mode === 'json') {
      this.buf += chunk;
      return [];
    }
    return this.split.push(chunk).flatMap((l) => this.line(l));
  }
  end(): AgentEvent[] {
    if (this.mode === 'jsonl') return this.split.flush().flatMap((l) => this.line(l));
    try {
      const v = this.textPath ? getPath(JSON.parse(this.buf), this.textPath) : JSON.parse(this.buf);
      return [{ kind: 'text-final', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }];
    } catch {
      return [
        { kind: 'warning', message: 'Output was not valid JSON; showing it as text.' },
        { kind: 'text-final', text: this.buf },
      ];
    }
  }
  private line(l: string): AgentEvent[] {
    if (!l.trim()) return [];
    try {
      const o = JSON.parse(l) as unknown;
      const v = this.textPath ? getPath(o, this.textPath) : undefined;
      if (typeof v === 'string') return [{ kind: 'text-delta', text: v }];
      return [];
    } catch {
      return [{ kind: 'warning', message: `Unparseable line: ${l.slice(0, 100)}` }];
    }
  }
}

export class CustomAdapter extends BaseAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly commandName: string;
  readonly docsUrl = 'https://github.com/';
  readonly installHint: string;
  readonly loginHint = 'Authentication is handled by the custom CLI itself.';
  override readonly isCustom = true;

  constructor(
    readonly config: CustomAgentConfig,
    private readonly isTrusted: () => boolean,
  ) {
    super();
    this.id = config.id;
    this.displayName = config.displayName;
    this.commandName = config.executable;
    this.installHint = `Check the executable path "${config.executable}" in aiCompareStudio.customAgents.`;
  }

  override async detectInstallation(ctx: AdapterContext) {
    const hasSep = /[\\/]/.test(this.config.executable);
    const explicit = hasSep ? this.config.executable : ctx.executablePath;
    return super.detectInstallation({ ...ctx, executablePath: explicit });
  }

  getCapabilities(): ProviderCapabilities {
    const ro = this.config.attestedReadOnly ? 'documented' : 'none';
    return {
      streaming: this.config.outputMode === 'text' || this.config.outputMode === 'jsonl' ? 'delta' : 'none',
      structuredEvents: false,
      resume: false,
      noTools: 'none',
      readOnly: ro,
      workspaceWrite: 'none',
      usage: false,
      cost: false,
      modelList: false,
      stdinPrompt: this.config.inputMode === 'stdin',
      notes: [
        'Custom agent: the extension cannot see or limit what this program does.',
        this.config.attestedReadOnly
          ? 'Read-only behaviour is attested by the configuration author, not enforced.'
          : 'No read-only guarantee: compare runs are blocked under the strict security policy.',
      ],
    };
  }

  buildExecutionRequest(input: ExecInput): ExecutionRequest {
    if (!this.isTrusted()) throw new UnsupportedError(`Custom agent "${this.id}" is not trusted. Review its configuration on the Agents page and trust it first.`);
    if (this.config.inputMode === 'file' && !input.promptFilePath) throw new UnsupportedError('Prompt file path missing for a file-input custom agent.');
    const args = this.config.args.map((a) => a.replaceAll('{model}', input.model ?? '').replaceAll('{promptFile}', input.promptFilePath ?? ''));
    const env: Record<string, string | undefined> = {};
    for (const name of this.config.envRefs) env[name] = process.env[name];
    return {
      args,
      stdin: this.config.inputMode === 'stdin' ? input.prompt : undefined,
      env,
      minimalEnv: true,
      security: {
        access: this.config.attestedReadOnly ? 'read-only' : 'unrestricted',
        enforced: [`environment limited to a safe core plus: ${this.config.envRefs.join(', ') || 'nothing'}`, 'executed without a shell'],
        notEnforced: ['The extension cannot enforce what this program reads, writes or sends over the network.'],
        approvalsBypassed: false,
      },
      transformations: [],
      displayArgs: args,
    };
  }

  createParser(): OutputParser {
    return this.config.outputMode === 'text' ? new PlainTextParser() : new CustomJsonParser(this.config.outputMode, this.config.textPath);
  }

  override async getAuthenticationStatus(): Promise<ProviderStatus['auth']> {
    return { state: 'not-applicable', detail: 'Handled by the custom CLI.' };
  }
}
