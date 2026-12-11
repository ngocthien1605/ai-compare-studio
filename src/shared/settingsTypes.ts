import type { RubricCriterion } from '../core/types';

export interface StudioSettings {
  providers: { enabled: string[]; default: string[]; executablePaths: Record<string, string>; models: Record<string, string> };
  execution: {
    defaultMode: 'compare' | 'implement';
    contextMode: 'explicit' | 'workspace';
    maxParallel: number;
    timeoutSeconds: number;
    globalTimeoutSeconds: number;
    retryMaxAttempts: number;
    persistProviderSessions: boolean;
  };
  ui: { layout: 'two' | 'three' | 'four' | 'grid' | 'stacked' | 'focus' };
  storage: { location: string };
  worktree: { root: string; verifyCommand: string[] };
  sessions: { retentionDays: number };
  logging: { level: 'error' | 'warn' | 'info' | 'debug' };
  context: { maxBytes: number; ignorePatterns: string[]; redactSecrets: boolean };
  evaluation: { defaultRubric: RubricCriterion[]; judges: string[]; blind: boolean };
  security: { policy: 'strict' | 'standard'; allowUnrestrictedAgents: boolean };
  customAgents: unknown[];
  export: { includeRawLogs: boolean };
}
