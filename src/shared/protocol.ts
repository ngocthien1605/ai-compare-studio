import { z } from 'zod';

/** Messages between the Webview and the extension host. Both directions are validated at run time. */

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/);
const text = (max: number) => z.string().max(max);

export const ContextItemSchema = z.object({
  id: id,
  kind: z.enum(['file', 'folder', 'activeEditor', 'selection', 'gitDiff', 'gitStatus', 'text']),
  path: text(1000).optional(),
  label: text(300),
  text: text(400_000).optional(),
  language: text(40).optional(),
});

export const RubricSchema = z
  .array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), name: text(80), weight: z.number().min(0).max(100), description: text(300).optional() }))
  .min(1)
  .max(20);

const agent = z.object({ providerId: id, model: text(120).optional() });

export const TemplateSchema = z.object({
  id: id,
  title: text(120).min(1),
  category: text(60),
  tags: z.array(text(40)).max(20),
  body: text(100_000),
  favorite: z.boolean().default(false),
  builtin: z.boolean().default(false),
  updatedAt: z.string().default(''),
});

export const SETTING_KEYS = [
  'providers.enabled',
  'providers.default',
  'execution.defaultMode',
  'execution.contextMode',
  'execution.maxParallel',
  'execution.timeoutSeconds',
  'execution.globalTimeoutSeconds',
  'execution.retryMaxAttempts',
  'ui.layout',
  'sessions.retentionDays',
  'logging.level',
  'context.maxBytes',
  'context.ignorePatterns',
  'context.redactSecrets',
  'evaluation.blind',
  'evaluation.judges',
  'evaluation.defaultRubric',
  'export.includeRawLogs',
  'security.policy',
  'security.allowUnrestrictedAgents',
] as const;

export const ToHost = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('refreshProviders'), providerId: id.optional() }),
  z.object({ type: z.literal('providerAction'), providerId: id, action: z.enum(['openDocs', 'openAuthTerminal', 'configurePath', 'configureModel', 'toggle', 'trust', 'test', 'installHelp']) }),
  z.object({
    type: z.literal('previewPrompt'),
    prompt: text(200_000),
    variables: z.record(z.string(), text(100_000)).default({}),
    contextItems: z.array(ContextItemSchema).max(200).default([]),
    contextMode: z.enum(['explicit', 'workspace']),
    agents: z.array(agent).max(12),
    sharedInstructions: text(10_000).optional(),
    perAgentInstructions: z.record(id, text(10_000)).optional(),
    mode: z.enum(['compare', 'implement']).default('compare'),
  }),
  z.object({
    type: z.literal('run'),
    prompt: text(200_000).min(1),
    title: text(120).optional(),
    mode: z.enum(['compare', 'implement']),
    contextMode: z.enum(['explicit', 'workspace']),
    agents: z.array(agent).min(1).max(12),
    contextItems: z.array(ContextItemSchema).max(200).default([]),
    variables: z.record(z.string(), text(100_000)).default({}),
    sharedInstructions: text(10_000).optional(),
    perAgentInstructions: z.record(id, text(10_000)).optional(),
    workflow: z.boolean().optional(),
  }),
  z.object({ type: z.literal('cancel'), sessionId: id, runId: id.optional() }),
  z.object({ type: z.literal('cancelAll') }),
  z.object({ type: z.literal('retry'), sessionId: id, runIds: z.array(id).max(50).optional() }),
  z.object({ type: z.literal('continue'), sessionId: id, runId: id, text: text(50_000).min(1) }),
  z.object({ type: z.literal('judge'), sessionId: id, judges: z.array(id).min(1).max(8), rubric: RubricSchema, blind: z.boolean() }),
  z.object({
    type: z.literal('crossReview'),
    sessionId: id,
    reviewers: z.array(id).min(1).max(8),
    strategy: z.enum(['all-to-all', 'custom']),
    custom: z
      .array(z.object({ reviewerProviderId: id, targetRunId: id }))
      .max(100)
      .optional(),
  }),
  z.object({ type: z.literal('synthesize'), sessionId: id, providerId: id }),
  z.object({ type: z.literal('workflow'), sessionId: id, reviewers: z.array(id).min(1), judges: z.array(id).min(1), synthesizer: id, rubric: RubricSchema, blind: z.boolean() }),
  z.object({ type: z.literal('exportSession'), sessionId: id, formats: z.array(z.enum(['markdown', 'json', 'html'])).min(1) }),
  z.object({ type: z.literal('listSessions') }),
  z.object({ type: z.literal('openSession'), sessionId: id }),
  z.object({ type: z.literal('renameSession'), sessionId: id, title: text(120).min(1) }),
  z.object({ type: z.literal('duplicateSession'), sessionId: id }),
  z.object({ type: z.literal('deleteSession'), sessionId: id }),
  z.object({ type: z.literal('rerunSession'), sessionId: id }),
  z.object({ type: z.literal('pickContext'), kind: z.enum(['files', 'folder', 'activeEditor', 'selection', 'gitDiff', 'gitStatus']) }),
  z.object({ type: z.literal('previewContext'), items: z.array(ContextItemSchema).max(200), mode: z.enum(['explicit', 'workspace']) }),
  z.object({ type: z.literal('promptFrom'), source: z.enum(['file', 'activeEditor', 'selection']) }),
  z.object({ type: z.literal('savePromptFile'), text: text(200_000) }),
  z.object({ type: z.literal('libSave'), template: TemplateSchema }),
  z.object({ type: z.literal('libDelete'), id: id }),
  z.object({ type: z.literal('libFavorite'), id: id }),
  z.object({ type: z.literal('libDuplicate'), id: id }),
  z.object({ type: z.literal('libImport') }),
  z.object({ type: z.literal('libExport') }),
  z.object({ type: z.literal('libUse'), id: id }),
  z.object({ type: z.literal('wtInspect') }),
  z.object({ type: z.literal('wtOpen'), sessionId: id, runId: id }),
  z.object({ type: z.literal('wtCleanup'), sessionId: id, runId: id }),
  z.object({ type: z.literal('openArtifact'), sessionId: id, runId: id, kind: z.enum(['response', 'raw', 'prompt', 'diff', 'command']) }),
  z.object({ type: z.literal('diffRuns'), sessionId: id, runIdA: id, runIdB: id }),
  z.object({ type: z.literal('saveResponse'), sessionId: id, runId: id }),
  z.object({ type: z.literal('copy'), text: text(1_000_000) }),
  z.object({ type: z.literal('updateSetting'), key: z.enum(SETTING_KEYS), value: z.unknown() }),
  z.object({ type: z.literal('openVsCodeSettings') }),
  z.object({ type: z.literal('runDiagnostics') }),
  z.object({ type: z.literal('openOutput') }),
]);
export type ToHostMessage = z.infer<typeof ToHost>;

export type ToWebview =
  | { type: 'init'; payload: InitPayload }
  | { type: 'providers'; providers: unknown[] }
  | { type: 'sessions'; sessions: unknown[] }
  | { type: 'session'; session: unknown }
  | { type: 'runPatch'; sessionId: string; runId: string; patch: Record<string, unknown>; textDelta?: string }
  | { type: 'preview'; preview: PromptPreview }
  | { type: 'contextItems'; items: z.infer<typeof ContextItemSchema>[] }
  | { type: 'contextManifest'; manifest: unknown }
  | { type: 'promptText'; text: string; source: string; onlyIfEmpty?: boolean }
  | { type: 'command'; name: string }
  | { type: 'library'; templates: unknown[] }
  | { type: 'settings'; settings: unknown }
  | { type: 'repo'; repo: unknown }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'diagnostics'; report: string }
  | { type: 'navigate'; page: string }
  | { type: 'busy'; busy: boolean; what?: string };

export interface InitPayload {
  providers: unknown[];
  sessions: unknown[];
  library: unknown[];
  settings: unknown;
  workspace: { name: string; trusted: boolean; hasFolder: boolean };
  variables: { currentFile: string; selectedText: string; language: string; gitBranch: string; workspaceName: string };
  activeSessionId?: string;
}

export interface PromptPreview {
  resolvedPrompt: string;
  used: string[];
  unresolved: string[];
  contextBytes: number;
  contextHash?: string;
  estimatedTokens: number;
  manifest?: unknown;
  perAgent: {
    providerId: string;
    displayName: string;
    chars: number;
    hash: string;
    transformations: string[];
    security: { access: string; enforced: string[]; notEnforced: string[] } | undefined;
    problems: string[];
    blocked?: string;
  }[];
  disclosure: string[];
  warnings: string[];
}
