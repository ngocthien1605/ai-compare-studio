/** Shared domain types. This file must stay free of "vscode" imports so that it can be used by tests and the webview. */

export type RunStatus = 'IDLE' | 'QUEUED' | 'STARTING' | 'RUNNING' | 'WAITING_FOR_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TIMED_OUT' | 'INTERRUPTED';

export type RunRole = 'response' | 'implementation' | 'review' | 'judge' | 'synthesis';
export type ExecMode = 'compare' | 'implement';
export type ContextMode = 'explicit' | 'workspace';
/** What the agent is allowed to do while running. */
export type AccessLevel = 'no-tools' | 'read-only' | 'workspace-write';

export type Enforcement = 'verified' | 'documented' | 'none';

export interface ProviderCapabilities {
  /** delta = token/partial text, item = whole messages as they finish, none = text appears at the end */
  streaming: 'delta' | 'item' | 'none';
  structuredEvents: boolean;
  resume: boolean;
  /** Can the CLI run with all tools disabled? */
  noTools: Enforcement;
  /** Can the CLI run with writes blocked? */
  readOnly: Enforcement;
  /** Can the CLI write inside the working folder only, with approval rules? */
  workspaceWrite: Enforcement;
  usage: boolean;
  /** Provider reports a cost figure (may be an API-equivalent estimate). */
  cost: boolean;
  modelList: boolean;
  /** Prompt sent through stdin (no command-line length limit). */
  stdinPrompt: boolean;
  /** Hard prompt length limit in characters when the prompt travels in argv. */
  maxPromptChars?: number;
  /** Plain-language limits shown on the Agents page. */
  notes: string[];
}

export interface SecurityPosture {
  access: AccessLevel | 'unrestricted';
  /** Boundaries the CLI itself enforces for this run. */
  enforced: string[];
  /** Boundaries the user might expect but the CLI does not enforce. */
  notEnforced: string[];
  /** True when the command line contains a flag that approves everything (never set by default). */
  approvalsBypassed: boolean;
}

export type AgentEvent =
  | { kind: 'session'; sessionId: string; model?: string }
  | { kind: 'text-delta'; text: string }
  /** Whole message that finished; the orchestrator appends it as a paragraph. */
  | { kind: 'text-block'; text: string }
  /** Authoritative final text; used only when nothing was streamed. */
  | { kind: 'text-final'; text: string }
  | { kind: 'tool'; id: string; name: string; status: 'started' | 'completed' | 'failed'; summary?: string }
  | { kind: 'usage'; usage: UsageMetrics }
  | { kind: 'warning'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'done'; ok: boolean };

export interface UsageMetrics {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  totalTokens?: number;
  /** Cost as reported by the CLI. On a subscription login this is an API-equivalent estimate, not a charge. */
  costUsd?: number;
  costNote?: string;
  durationMs?: number;
  /** Provider that produced the figures; nothing here is computed by the extension. */
  source: 'provider';
}

export interface ToolActivity {
  id: string;
  name: string;
  status: 'started' | 'completed' | 'failed';
  summary?: string;
}

export interface DispatchedPrompt {
  text: string;
  hash: string;
  /** Provider-specific changes made to the shared prompt, empty when it was sent unchanged. */
  transformations: string[];
  chars: number;
}

export interface RunRecord {
  runId: string;
  providerId: string;
  role: RunRole;
  status: RunStatus;
  attempt: number;
  model?: string;
  requestedModel?: string;
  providerVersion?: string;
  providerSessionId?: string;
  /** Text shown to the user. Response text only, never reasoning. */
  text: string;
  tools: ToolActivity[];
  usage?: UsageMetrics;
  warnings: string[];
  error?: string;
  exitCode?: number | null;
  startedAt?: string;
  endedAt?: string;
  queuedAt: string;
  dispatched?: DispatchedPrompt;
  /** Redacted command line for display and diagnostics. */
  commandLine?: string;
  cwd?: string;
  security?: SecurityPosture;
  access?: AccessLevel;
  /** For reviews and judges: the runs they looked at. */
  targetRunIds?: string[];
  /** Implementation runs only. */
  worktree?: WorktreeRef;
  implementation?: ImplementationResult;
  stderrTail?: string;
  rawLogFile?: string;
  contextChars?: number;
  /** True when "Continue conversation" replayed earlier text instead of using a provider session. */
  replayed?: boolean;
  /** Provider session was kept on disk and the CLI supports resuming it. */
  resumable?: boolean;
  /** This run is a follow-up to another run of the same session. */
  continuationOf?: string;
}

export interface WorktreeRef {
  branch: string;
  path: string;
  baseCommit: string;
}

export interface ImplementationResult {
  changedFiles: string[];
  diffStat: string;
  diffFile?: string;
  verify?: { command: string[]; exitCode: number | null; durationMs: number; outputTail: string };
}

export interface PromptSnapshot {
  raw: string;
  resolved: string;
  variables: Record<string, string>;
  unresolved: string[];
  hash: string;
  createdAt: string;
  /** Present only when the user enabled per-agent instructions. */
  perAgentInstructions?: Record<string, string>;
  sharedInstructions?: string;
}

export interface ContextItemRef {
  id: string;
  kind: 'file' | 'folder' | 'activeEditor' | 'selection' | 'gitDiff' | 'gitStatus' | 'text';
  /** Workspace-relative or absolute path for file and folder. */
  path?: string;
  label: string;
  text?: string;
  language?: string;
}

export interface ContextManifest {
  mode: ContextMode;
  included: { path: string; label: string; bytes: number; hash: string; redactions: number }[];
  excluded: { path: string; reason: string }[];
  warnings: string[];
  estimatedTokens: number;
  serializedBytes: number;
  hash: string;
  truncated: boolean;
}

export interface AgentSelection {
  providerId: string;
  model?: string;
}

export interface RubricCriterion {
  id: string;
  name: string;
  weight: number;
  description?: string;
}

export interface JudgeEvaluation {
  candidateId: string;
  criterionScores: Record<string, number>;
  weightedScore: number;
  strengths: string[];
  weaknesses: string[];
  factualErrors: string[];
  securityRisks: string[];
  missingRequirements: string[];
  supportingEvidence: string[];
  uncertainties: string[];
  recommendation: string;
}

export interface JudgeResult {
  id: string;
  judgeProviderId: string;
  judgeRunId: string;
  blind: boolean;
  /** Candidate order shown to the judge (labels in order). */
  order: string[];
  /** label -> runId. Kept so the dashboard can map anonymised labels back to runs. */
  labelToRunId: Record<string, string>;
  rubric: RubricCriterion[];
  evaluations: JudgeEvaluation[];
  parseError?: string;
  createdAt: string;
}

export interface Consolidation {
  runId: string;
  providerId: string;
  text: string;
  sourceRunIds: string[];
  createdAt: string;
  note: string;
}

export interface WorkflowRunState {
  workflowId: string;
  steps: { id: string; kind: string; status: 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'waiting'; detail?: string }[];
}

export interface Session {
  schema: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  workspaceId: string;
  workspaceName: string;
  gitBaseCommit?: string;
  gitBranch?: string;
  mode: ExecMode;
  contextMode: ContextMode;
  prompt: PromptSnapshot;
  context?: ContextManifest;
  agents: AgentSelection[];
  settings: { timeoutSeconds: number; globalTimeoutSeconds: number; maxParallel: number; retryMaxAttempts: number; securityPolicy: string };
  runs: RunRecord[];
  judgements: JudgeResult[];
  consolidated?: Consolidation;
  workflow?: WorkflowRunState;
  errors: string[];
  /** Process id of the extension host that last saved this session. Lets another window tell a live run from a dead one. */
  ownerPid?: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mode: ExecMode;
  agents: string[];
  statuses: Record<string, RunStatus>;
  promptPreview: string;
  interrupted: boolean;
}

export interface ProviderStatus {
  id: string;
  displayName: string;
  enabled: boolean;
  installed: boolean;
  executablePath?: string;
  version?: string;
  auth: { state: 'authenticated' | 'unauthenticated' | 'unknown' | 'not-applicable'; detail: string };
  defaultModel?: string;
  capabilities: ProviderCapabilities;
  health: { state: 'ready' | 'unverified' | 'needs-setup' | 'missing' | 'error' | 'disabled'; message: string; checkedAt: string };
  lastRun?: { status: RunStatus; at: string; sessionId: string };
  docsUrl: string;
  installHint: string;
  loginHint: string;
  isCustom: boolean;
  trusted?: boolean;
  models: { supported: boolean; list: string[]; note: string };
}

export interface PromptTemplate {
  id: string;
  title: string;
  category: string;
  tags: string[];
  body: string;
  favorite: boolean;
  builtin: boolean;
  updatedAt: string;
}
