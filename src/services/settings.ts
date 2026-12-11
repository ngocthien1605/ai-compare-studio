import { DEFAULT_RUBRIC } from '../core/evaluation';
import type { RubricCriterion } from '../core/types';
import type { OrchestratorConfig } from '../core/orchestrator';

export type { StudioSettings } from '../shared/settingsTypes';
import type { StudioSettings } from '../shared/settingsTypes';

type Get = (key: string, fallback: unknown) => unknown;

const num = (v: unknown, d: number, min: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d);
const strs = (v: unknown, d: string[]): string[] => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : d);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : d);
const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string>) : {};

/** Read and sanitise the aiCompareStudio.* settings. Bad values fall back to safe defaults. */
export function readSettings(get: Get): StudioSettings {
  const rubric = get('evaluation.defaultRubric', DEFAULT_RUBRIC);
  return {
    providers: {
      enabled: strs(get('providers.enabled', null), ['claude', 'codex', 'copilot', 'pi', 'grok']),
      default: strs(get('providers.default', null), ['claude', 'codex']),
      executablePaths: strMap(get('providers.executablePaths', {})),
      models: strMap(get('providers.models', {})),
    },
    execution: {
      defaultMode: oneOf(get('execution.defaultMode', 'compare'), ['compare', 'implement'], 'compare'),
      contextMode: oneOf(get('execution.contextMode', 'explicit'), ['explicit', 'workspace'], 'explicit'),
      maxParallel: num(get('execution.maxParallel', 4), 4, 1, 8),
      timeoutSeconds: num(get('execution.timeoutSeconds', 300), 300, 10, 7200),
      globalTimeoutSeconds: num(get('execution.globalTimeoutSeconds', 900), 900, 10, 14400),
      retryMaxAttempts: num(get('execution.retryMaxAttempts', 1), 1, 0, 3),
      persistProviderSessions: get('execution.persistProviderSessions', false) === true,
    },
    ui: { layout: oneOf(get('ui.layout', 'grid'), ['two', 'three', 'four', 'grid', 'stacked', 'focus'], 'grid') },
    storage: { location: String(get('storage.location', '') ?? '') },
    worktree: { root: String(get('worktree.root', '') ?? ''), verifyCommand: strs(get('worktree.verifyCommand', []), []) },
    sessions: { retentionDays: num(get('sessions.retentionDays', 90), 90, 0, 3650) },
    logging: { level: oneOf(get('logging.level', 'info'), ['error', 'warn', 'info', 'debug'], 'info') },
    context: {
      maxBytes: num(get('context.maxBytes', 200000), 200000, 1000, 5_000_000),
      ignorePatterns: strs(get('context.ignorePatterns', null), ['node_modules/**', 'dist/**', 'out/**', '.git/**', '**/*.min.js', '**/*.map']),
      redactSecrets: get('context.redactSecrets', true) !== false,
    },
    evaluation: {
      defaultRubric: Array.isArray(rubric) && rubric.length ? (rubric as RubricCriterion[]) : DEFAULT_RUBRIC,
      judges: strs(get('evaluation.judges', []), []),
      blind: get('evaluation.blind', true) !== false,
    },
    security: { policy: oneOf(get('security.policy', 'strict'), ['strict', 'standard'], 'strict'), allowUnrestrictedAgents: get('security.allowUnrestrictedAgents', false) === true },
    customAgents: Array.isArray(get('customAgents', [])) ? (get('customAgents', []) as unknown[]) : [],
    export: { includeRawLogs: get('export.includeRawLogs', false) === true },
  };
}

export function toOrchestratorConfig(s: StudioSettings): OrchestratorConfig {
  return {
    maxParallel: s.execution.maxParallel,
    timeoutSeconds: s.execution.timeoutSeconds,
    globalTimeoutSeconds: s.execution.globalTimeoutSeconds,
    retryMaxAttempts: s.execution.retryMaxAttempts,
    securityPolicy: s.security.policy,
    allowUnrestricted: s.security.allowUnrestrictedAgents,
    persistProviderSessions: s.execution.persistProviderSessions,
  };
}
