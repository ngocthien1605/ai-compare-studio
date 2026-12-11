import { describe, expect, it } from 'vitest';
import { ClaudeAdapter } from '../../src/providers/claude';
import { CodexAdapter } from '../../src/providers/codex';
import { PiAdapter } from '../../src/providers/pi';
import { GrokAdapter } from '../../src/providers/grok';
import { CopilotAdapter, COPILOT_MAX_PROMPT_CHARS } from '../../src/providers/copilot';
import { UnsupportedError, type ExecInput } from '../../src/providers/base';
import { securityProblems } from '../../src/core/orchestrator';

const base = (o: Partial<ExecInput> = {}): ExecInput => ({ prompt: 'hello', cwd: '/w', access: 'no-tools', ...o });
// Copilot's non-interactive mode requires --allow-all-tools; it is paired with deny lists (documented in docs/security.md). The broader --allow-all, --yolo, -paths and -urls flags are never used.
const BYPASS = /dangerously|bypassPermissions|--yolo|--allow-all(?!-tools)|skip-permissions|--force/;

describe('command construction', () => {
  it('Claude: no-tools profile uses safe-mode, empty tool list, dontAsk and stdin', () => {
    const r = new ClaudeAdapter().buildExecutionRequest(base());
    expect(r.args).toEqual(expect.arrayContaining(['-p', '--safe-mode', '--no-session-persistence']));
    expect(r.args[r.args.indexOf('--tools') + 1]).toBe('');
    expect(r.args[r.args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(r.stdin).toBe('hello');
    expect(r.args).not.toContain('hello');
    expect(r.args).not.toContain('--bare');
  });
  it('Claude: read-only allows only Read, Grep, Glob', () => {
    const r = new ClaudeAdapter().buildExecutionRequest(base({ access: 'read-only' }));
    expect(r.args[r.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
  });
  it('Claude: implementation uses acceptEdits without Bash and never bypasses permissions', () => {
    const r = new ClaudeAdapter().buildExecutionRequest(base({ access: 'workspace-write' }));
    expect(r.args[r.args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(r.args.join(' ')).not.toMatch(/Bash/);
  });
  it('Claude: resume replaces --no-session-persistence', () => {
    const r = new ClaudeAdapter().buildExecutionRequest(base({ resumeSessionId: 'abc' }));
    expect(r.args).toEqual(expect.arrayContaining(['--resume', 'abc']));
    expect(r.args).not.toContain('--no-session-persistence');
  });
  it('Codex: read-only sandbox, ephemeral, ignores user config, prompt on stdin', () => {
    const r = new CodexAdapter().buildExecutionRequest(base());
    expect(r.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(r.args[r.args.indexOf('-s') + 1]).toBe('read-only');
    expect(r.args).toEqual(expect.arrayContaining(['--ephemeral', '--ignore-user-config']));
    expect(r.args.at(-1)).toBe('-');
  });
  it('Codex: resume puts the sandbox in -c because "exec resume" has no -s', () => {
    const r = new CodexAdapter().buildExecutionRequest(base({ resumeSessionId: 'T1', persistSession: true }));
    expect(r.args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(r.args).toContain('sandbox_mode="read-only"');
    expect(r.args).not.toContain('-s');
    expect(r.args).not.toContain('--ephemeral');
  });
  it('PI: --no-tools for explicit mode; implementation needs an explicit opt-in', () => {
    expect(new PiAdapter().buildExecutionRequest(base()).args).toContain('--no-tools');
    expect(() => new PiAdapter().buildExecutionRequest(base({ access: 'workspace-write' }))).toThrow(UnsupportedError);
    expect(new PiAdapter().buildExecutionRequest(base({ access: 'workspace-write', allowUnrestricted: true })).args.join(' ')).toContain('edit,write');
  });
  it('Grok: prompt on stdin, tool allow-list plus deny rules, no memory; implementation needs an opt-in', () => {
    const a = new GrokAdapter();
    const ro = a.buildExecutionRequest(base({ access: 'read-only' }));
    expect(ro.stdin).toBe('hello');
    expect(ro.args.slice(0, 3)).toEqual(['-p', '--output-format', 'streaming-json']);
    expect(ro.args).toEqual(expect.arrayContaining(['--no-memory', '--no-subagents', '--disable-web-search']));
    expect(ro.args[ro.args.indexOf('--tools') + 1]).toBe('read_file,list_dir,grep,glob');
    const denied = ro.args.flatMap((x, i) => (x === '--deny' ? [ro.args[i + 1]] : []));
    expect(denied).toEqual(expect.arrayContaining(['write', 'search_replace', 'run_terminal_command']));
    const nt = a.buildExecutionRequest(base({ access: 'no-tools', model: 'grok-4.7' }));
    expect(nt.args[nt.args.indexOf('--tools') + 1]).toBe('todo_write');
    expect(nt.args[nt.args.indexOf('--model') + 1]).toBe('grok-4.7');
    expect(nt.args).not.toContain('hello');
    expect(() => a.buildExecutionRequest(base({ access: 'workspace-write' }))).toThrow(UnsupportedError);
    const w = a.buildExecutionRequest(base({ access: 'workspace-write', allowUnrestricted: true }));
    expect(w.security).toMatchObject({ access: 'unrestricted', approvalsBypassed: true });
    expect(w.args).not.toContain('--tools');
  });
  it('Copilot: prompt travels in -p with a size limit, tools are denied', () => {
    const a = new CopilotAdapter();
    const r = a.buildExecutionRequest(base({ access: 'read-only' }));
    expect(r.args).toEqual(expect.arrayContaining(['-p', 'hello', '--deny-tool', 'shell']));
    expect(r.displayArgs.at(-1)).toBe('<prompt>');
    expect(() => a.buildExecutionRequest(base({ prompt: 'x'.repeat(COPILOT_MAX_PROMPT_CHARS + 1) }))).toThrow(/limit/);
    expect(() => a.buildExecutionRequest(base({ access: 'workspace-write' }))).toThrow(UnsupportedError);
  });
  it('no provider uses a permission-bypass flag in any mode', () => {
    for (const a of [new ClaudeAdapter(), new CodexAdapter(), new CopilotAdapter(), new PiAdapter(), new GrokAdapter()]) {
      for (const access of ['no-tools', 'read-only', 'workspace-write'] as const) {
        try {
          const r = a.buildExecutionRequest(base({ access, allowUnrestricted: false }));
          expect(r.args.join(' '), a.id + ' ' + access).not.toMatch(BYPASS);
        } catch (e) {
          expect(e).toBeInstanceOf(UnsupportedError);
        }
      }
    }
  });
});

describe('capabilities and security gating', () => {
  it('declares unsupported operations explicitly', () => {
    expect(new CodexAdapter().getCapabilities().noTools).toBe('none');
    expect(new CopilotAdapter().getCapabilities().usage).toBe(false);
    expect(new PiAdapter().getCapabilities().resume).toBe(false);
    expect(new GrokAdapter().getCapabilities()).toMatchObject({ workspaceWrite: 'none', cost: false, usage: true, stdinPrompt: true });
  });
  it('blocks write access for providers without a write boundary unless opted in', () => {
    const copilot = new CopilotAdapter();
    expect(securityProblems(copilot, 'workspace-write', false).hard).toHaveLength(1);
    expect(securityProblems(copilot, 'workspace-write', true).soft).toHaveLength(1);
    expect(securityProblems(new ClaudeAdapter(), 'no-tools', false)).toEqual({ hard: [], soft: [] });
  });
});
