import type { ContextItemRef, ContextManifest, PromptTemplate, ProviderStatus, Session, SessionSummary, RunRecord, RubricCriterion } from '../../src/core/types';
import type { PromptPreview, ToWebview } from '../../src/shared/protocol';
import type { StudioSettings } from '../../src/shared/settingsTypes';

export type Page = 'compare' | 'sessions' | 'review' | 'worktrees' | 'agents' | 'library' | 'settings';
export type Layout = 'two' | 'three' | 'four' | 'grid' | 'stacked' | 'focus';

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  text: string;
}

export interface State {
  ready: boolean;
  page: Page;
  providers: ProviderStatus[];
  sessions: SessionSummary[];
  library: PromptTemplate[];
  settings: StudioSettings | null;
  workspace: { name: string; trusted: boolean; hasFolder: boolean };
  hostVars: { currentFile: string; selectedText: string; language: string; gitBranch: string; workspaceName: string };
  prompt: string;
  promptSource: string;
  title: string;
  mode: 'compare' | 'implement';
  contextMode: 'explicit' | 'workspace';
  selected: string[];
  models: Record<string, string>;
  contextItems: ContextItemRef[];
  manifest: ContextManifest | null;
  vars: { taskDescription: string; framework: string };
  sharedInstructions: string;
  perAgentEnabled: boolean;
  perAgent: Record<string, string>;
  preview: PromptPreview | null;
  session: Session | null;
  busy: string | null;
  toasts: Toast[];
  layout: Layout;
  syncScroll: boolean;
  focusProvider: string | null;
  repo: { info?: { isRepo: boolean; branch?: string; head?: string; dirtyFiles: string[]; warnings: string[] }; rows: unknown[] } | null;
  diagnostics: string | null;
  rubric: RubricCriterion[];
  command: { name: string; n: number } | null;
}

export const initialState: State = {
  ready: false,
  page: 'compare',
  providers: [],
  sessions: [],
  library: [],
  settings: null,
  workspace: { name: '', trusted: true, hasFolder: true },
  hostVars: { currentFile: '', selectedText: '', language: '', gitBranch: '', workspaceName: '' },
  prompt: '',
  promptSource: '',
  title: '',
  mode: 'compare',
  contextMode: 'explicit',
  selected: [],
  models: {},
  contextItems: [],
  manifest: null,
  vars: { taskDescription: '', framework: '' },
  sharedInstructions: '',
  perAgentEnabled: false,
  perAgent: {},
  preview: null,
  session: null,
  busy: null,
  toasts: [],
  layout: 'grid',
  syncScroll: false,
  focusProvider: null,
  repo: null,
  diagnostics: null,
  rubric: [],
  command: null,
};

export type Action =
  { type: 'host'; m: ToWebview } | { type: 'set'; patch: Partial<State> } | { type: 'dismissToast'; id: number } | { type: 'removeContext'; id: string } | { type: 'toggleAgent'; id: string };

let toastId = 1;

function mergeRun(run: RunRecord, patch: Record<string, unknown>, delta?: string): RunRecord {
  const next = { ...run, ...(patch as Partial<RunRecord>) };
  if (delta) next.text = (run.text ?? '') + delta;
  return next;
}

export function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'set':
      return { ...s, ...a.patch };
    case 'dismissToast':
      return { ...s, toasts: s.toasts.filter((t) => t.id !== a.id) };
    case 'removeContext':
      return { ...s, contextItems: s.contextItems.filter((c) => c.id !== a.id), manifest: null };
    case 'toggleAgent':
      return { ...s, selected: s.selected.includes(a.id) ? s.selected.filter((x) => x !== a.id) : [...s.selected, a.id] };
    case 'host': {
      const m = a.m;
      switch (m.type) {
        case 'init': {
          const p = m.payload;
          const settings = p.settings as StudioSettings;
          const providers = p.providers as ProviderStatus[];
          const wanted = settings.providers.default.filter((id) => providers.some((x) => x.id === id));
          return {
            ...s,
            ready: true,
            providers,
            sessions: p.sessions as SessionSummary[],
            library: p.library as PromptTemplate[],
            settings,
            workspace: p.workspace,
            hostVars: p.variables,
            layout: s.ready ? s.layout : settings.ui.layout,
            mode: s.ready ? s.mode : settings.execution.defaultMode,
            contextMode: s.ready ? s.contextMode : settings.execution.contextMode,
            selected: s.selected.length ? s.selected : wanted,
            rubric: s.rubric.length ? s.rubric : settings.evaluation.defaultRubric,
          };
        }
        case 'providers':
          return { ...s, providers: m.providers as ProviderStatus[] };
        case 'sessions':
          return { ...s, sessions: m.sessions as SessionSummary[] };
        case 'session': {
          return { ...s, session: m.session as Session };
        }
        case 'runPatch': {
          if (!s.session || s.session.id !== m.sessionId) return s;
          return { ...s, session: { ...s.session, runs: s.session.runs.map((r) => (r.runId === m.runId ? mergeRun(r, m.patch, m.textDelta) : r)) } };
        }
        case 'preview':
          return { ...s, preview: m.preview };
        case 'contextItems':
          return { ...s, contextItems: [...s.contextItems, ...m.items.filter((i) => !s.contextItems.some((c) => c.id === i.id))] as ContextItemRef[], manifest: null };
        case 'contextManifest':
          return { ...s, manifest: m.manifest as ContextManifest };
        case 'promptText':
          if (m.onlyIfEmpty && s.prompt.trim()) return s;
          return { ...s, prompt: m.text, promptSource: m.source, preview: null };
        case 'library':
          return { ...s, library: m.templates as PromptTemplate[] };
        case 'settings':
          return { ...s, settings: m.settings as StudioSettings };
        case 'repo':
          return { ...s, repo: m.repo as State['repo'] };
        case 'toast':
          return { ...s, toasts: [...s.toasts.slice(-3), { id: toastId++, level: m.level, text: m.text }] };
        case 'diagnostics':
          return { ...s, diagnostics: m.report };
        case 'navigate':
          return { ...s, page: m.page as Page };
        case 'busy':
          return { ...s, busy: m.busy ? (m.what ?? 'Working') : null };
        case 'command':
          return { ...s, command: { name: m.name, n: (s.command?.n ?? 0) + 1 } };
      }
    }
  }
  return s;
}

export const TERMINAL_STATUSES = ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED'];
export const isActive = (r: RunRecord): boolean => ['QUEUED', 'STARTING', 'RUNNING', 'WAITING_FOR_APPROVAL', 'IDLE'].includes(r.status);
