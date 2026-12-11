import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Orchestrator } from './core/orchestrator';
import { PromptLibrary } from './core/promptLibrary';
import { ensureStore } from './core/sessions';
import { collectImplementation } from './core/worktree';
import { SinkLogger } from './infrastructure/logging/logger';
import { ProviderRegistry } from './providers/registry';
import { readSettings, toOrchestratorConfig, type StudioSettings } from './services/settings';
import { StudioService } from './services/studio';
import { StudioController } from './ui/controller';
import type { HostApi } from './ui/hostApi';
import { StudioPanel, type PanelPage } from './ui/panel';
import { AgentsTree, PromptsTree, SessionsTree } from './ui/trees';
import type { ToWebview } from './shared/protocol';

const SCHEME = 'ai-compare';

class VirtualDocs implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private readonly ev = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.ev.event;
  put(title: string, content: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: '/' + title.replace(/[\\\\/:*?"<>|]+/g, '_'), query: String(this.docs.size) });
    this.docs.set(uri.toString(), content);
    return uri;
  }
  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }
}

/** Returned from activate(). The `test` part exists only when VS Code runs the extension's own tests (ExtensionMode.Test). */
export interface ExtensionApi {
  ready: Promise<void>;
  webviewReady: () => Promise<void>;
  test?: {
    handle: (message: unknown) => Promise<void>;
    posted: ToWebview[];
    dialogs: { message: string; detail?: string }[];
    storageRoot: string;
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
  // In the extension's own test run, modal dialogs are recorded and approved automatically so that a real run can be scripted.
  // This never applies to a normal installation: ExtensionMode.Test is only set by the test launcher.
  const testMode = context.extensionMode === vscode.ExtensionMode.Test;
  const testPosted: ToWebview[] = [];
  const testDialogs: { message: string; detail?: string }[] = [];
  const cfg = () => vscode.workspace.getConfiguration('aiCompareStudio');
  const get = (key: string, fallback: unknown): unknown => cfg().get(key, fallback);
  const settings = (): StudioSettings => readSettings(get);

  const channel = vscode.window.createOutputChannel('AI Compare Studio');
  context.subscriptions.push(channel);
  const logger = new SinkLogger(
    (l) => channel.appendLine(l),
    () => settings().logging.level,
  );
  logger.info(`Activating AI Compare Studio ${(context.extension.packageJSON as { version: string }).version}`);

  const storageRoot = settings().storage.location || context.globalStorageUri.fsPath;
  await fs.mkdir(storageRoot, { recursive: true });
  const scratch = path.join(storageRoot, 'scratch');
  await fs.mkdir(scratch, { recursive: true });
  const store = await ensureStore(storageRoot);
  // Repair persisted runs before any controller or command can cache a session.
  let interrupted: string[] = [];
  try {
    interrupted = await store.markInterrupted();
  } catch (e) {
    logger.error('startup interruption repair failed', e);
  }
  const library = new PromptLibrary(storageRoot);

  const registry = new ProviderRegistry(() => {
    const s = settings();
    return {
      enabled: s.providers.enabled,
      executablePaths: s.providers.executablePaths,
      models: s.providers.models,
      customAgents: s.customAgents,
      trustedCustom: context.globalState.get<Record<string, string>>('trustedCustom', {}),
    };
  });

  const docs = new VirtualDocs();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, docs));

  const folder = () => vscode.workspace.workspaceFolders?.[0];

  // While the studio (a Webview) has focus, VS Code reports no active text editor. And a file shown in a custom editor (for example a rendered
  // Markdown editor) is never a text editor at all. So remember the last file tab the user looked at, whichever kind of editor showed it.
  type Seen = { document: vscode.TextDocument; selection: vscode.Selection };
  let lastSeen: Seen | undefined;
  let lastUri: vscode.Uri | undefined;
  const okScheme = (u: vscode.Uri) => u.scheme === 'file' || u.scheme === 'untitled';
  const remember = (ed: vscode.TextEditor | undefined) => {
    if (ed && okScheme(ed.document.uri)) {
      lastSeen = { document: ed.document, selection: ed.selection };
      lastUri = ed.document.uri;
    }
  };
  const tabUri = (tab: vscode.Tab): vscode.Uri | undefined => {
    const i = tab.input;
    const u = i instanceof vscode.TabInputText || i instanceof vscode.TabInputCustom ? i.uri : undefined;
    return u && okScheme(u) ? u : undefined;
  };
  const openFileTabs = () => {
    const seen = new Map<string, vscode.Uri>();
    for (const g of vscode.window.tabGroups.all)
      for (const tab of g.tabs) {
        const u = tabUri(tab);
        if (u) seen.set(u.toString(), u);
      }
    return [...seen.values()];
  };
  remember(vscode.window.activeTextEditor);
  for (const g of vscode.window.tabGroups.all) {
    const u = g.activeTab ? tabUri(g.activeTab) : undefined;
    if (u && !lastUri) lastUri = u;
  }
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(remember),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === vscode.window.activeTextEditor) remember(e.textEditor);
    }),
    vscode.window.tabGroups.onDidChangeTabs((e) => {
      for (const tab of [...e.opened, ...e.changed]) {
        const u = tab.isActive ? tabUri(tab) : undefined;
        if (u) lastUri = u;
      }
    }),
  );
  const describe = (doc: vscode.TextDocument, selection?: vscode.Selection) => ({
    path: doc.uri.fsPath,
    relPath: vscode.workspace.asRelativePath(doc.uri, false),
    text: doc.getText().slice(0, 400000),
    language: doc.languageId,
    selectedText: selection && !selection.isEmpty ? doc.getText(selection) : undefined,
  });
  const syncEditor = () => {
    const live = vscode.window.activeTextEditor;
    if (live) return describe(live.document, live.selection);
    if (lastSeen && !lastSeen.document.isClosed && (!lastUri || lastSeen.document.uri.toString() === lastUri.toString())) return describe(lastSeen.document, lastSeen.selection);
    const doc = lastUri ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === lastUri!.toString()) : undefined;
    return doc ? describe(doc) : undefined;
  };

  const host: HostApi = {
    workspace() {
      const f = folder();
      return f ? { id: f.uri.toString(), name: f.name, root: f.uri.fsPath } : undefined;
    },
    isTrusted: () => vscode.workspace.isTrusted,
    activeEditor: syncEditor,
    async currentFile() {
      const quick = syncEditor();
      if (quick) return quick;
      let uri = lastUri;
      if (!uri) {
        const tabs = openFileTabs();
        if (tabs.length === 1) uri = tabs[0];
        else if (tabs.length > 1) {
          const pick = await vscode.window.showQuickPick(
            tabs.map((u) => ({ label: vscode.workspace.asRelativePath(u, false), uri: u })),
            { placeHolder: 'Which open file should be attached?' },
          );
          uri = pick?.uri;
        }
      }
      if (!uri) return undefined;
      try {
        return describe(await vscode.workspace.openTextDocument(uri));
      } catch {
        return undefined; // for example a binary file such as .xlsx
      }
    },
    async pickPaths(kind) {
      const r = await vscode.window.showOpenDialog({
        canSelectFiles: kind === 'files',
        canSelectFolders: kind === 'folder',
        canSelectMany: kind === 'files',
        defaultUri: folder()?.uri,
        openLabel: 'Attach',
      });
      return r?.map((u) => u.fsPath) ?? [];
    },
    async openPromptFile() {
      const r = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Text or Markdown': ['md', 'txt', 'markdown', 'prompt'] }, defaultUri: folder()?.uri });
      const u = r?.[0];
      if (!u) return undefined;
      const bytes = await vscode.workspace.fs.readFile(u);
      return { path: u.fsPath, text: Buffer.from(bytes).toString('utf8').slice(0, 200000) };
    },
    async savePromptFile(text) {
      const u = await vscode.window.showSaveDialog({ defaultUri: folder() ? vscode.Uri.joinPath(folder()!.uri, 'prompt.md') : undefined, filters: { Markdown: ['md'] } });
      if (!u) return undefined;
      await vscode.workspace.fs.writeFile(u, Buffer.from(text, 'utf8'));
      return u.fsPath;
    },
    async saveTextFile(defaultName, text) {
      const u = await vscode.window.showSaveDialog({ defaultUri: folder() ? vscode.Uri.joinPath(folder()!.uri, defaultName) : vscode.Uri.file(path.join(os.homedir(), defaultName)) });
      if (!u) return undefined;
      await vscode.workspace.fs.writeFile(u, Buffer.from(text, 'utf8'));
      return u.fsPath;
    },
    async openJsonFile() {
      const r = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { JSON: ['json'] } });
      return r?.[0] ? Buffer.from(await vscode.workspace.fs.readFile(r[0])).toString('utf8') : undefined;
    },
    async confirm({ message, detail, ok }) {
      if (testMode) {
        testDialogs.push({ message, detail });
        return true;
      }
      return (await vscode.window.showWarningMessage(message, { modal: true, detail }, ok)) === ok;
    },
    notify(level, text, action) {
      const fn = level === 'error' ? vscode.window.showErrorMessage : level === 'warn' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      void (action ? fn(text, action.label) : fn(text)).then((c) => {
        if (c && action && c === action.label) action.run();
      });
    },
    copy: async (t) => vscode.env.clipboard.writeText(t),
    async openExternal(url) {
      // Only https documentation links that come from provider adapters are opened.
      if (/^https:\/\//.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url));
    },
    async openText(title, content, language) {
      const doc = await vscode.workspace.openTextDocument(docs.put(title, content));
      if (language) await vscode.languages.setTextDocumentLanguage(doc, language);
      await vscode.window.showTextDocument(doc, { preview: true });
    },
    async openFile(p) {
      await vscode.window.showTextDocument(vscode.Uri.file(p));
    },
    async openFolderWindow(p) {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(p), { forceNewWindow: true });
    },
    async revealInOs(p) {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p));
    },
    async diff(lt, l, rt, r, title) {
      await vscode.commands.executeCommand('vscode.diff', docs.put(lt, l), docs.put(rt, r), title);
    },
    openTerminal(name, cmd) {
      const t = vscode.window.createTerminal({ name });
      t.show();
      t.sendText(cmd, false); // typed, not executed: the user presses Enter
    },
    promptInput: async ({ title, value, prompt }) => vscode.window.showInputBox({ title, value, prompt }),
    async pickFile(title) {
      const r = await vscode.window.showOpenDialog({ canSelectMany: false, title, openLabel: 'Select' });
      return r?.[0]?.fsPath;
    },
    async updateSetting(key, value) {
      await cfg().update(key, value, vscode.ConfigurationTarget.Global);
    },
    openSettingsUi() {
      void vscode.commands.executeCommand('workbench.action.openSettings', '@ext:' + context.extension.id);
    },
    showOutput: () => channel.show(true),
    getState: <T>(key: string, fallback: T) => context.globalState.get<T>(key, fallback),
    setState: async (key, value) => context.globalState.update(key, value),
  };

  const orch = new Orchestrator({
    registry,
    store,
    scratchDir: scratch,
    logger,
    getConfig: () => toOrchestratorConfig(settings()),
    confirmSecurity: (q) =>
      host.confirm({
        message: `${q.displayName} cannot fully enforce the requested safety boundary.`,
        detail: q.problems.join('\n') + '\n\nYour security policy is "standard", so you can continue at your own risk.',
        ok: 'Run anyway',
      }),
    collectImplementation: (run, wt, session) =>
      collectImplementation(wt, { verifyCommand: settings().worktree.verifyCommand, diffFile: store.artifactPath(session.id, 'diffs', `${run.providerId}.diff`) }),
  });
  const studio = new StudioService(orch, store, registry);

  const post = (m: ToWebview): void => {
    if (testMode) testPosted.push(m);
    panel?.post(m);
  };
  const controller = new StudioController({ host, registry, orch, studio, store, library, getSettings: settings, post, logger, storageRoot });
  const panel = new StudioPanel(
    context.extensionUri,
    (m) => void controller.handle(m),
    () => undefined,
  );

  // ---- views ----
  const agentsTree = new AgentsTree(() => registry.getCached());
  const sessionsTree = new SessionsTree(() => store.list());
  const promptsTree = new PromptsTree(() => library.list());
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('aiCompareStudio.agents', agentsTree),
    vscode.window.registerTreeDataProvider('aiCompareStudio.sessions', sessionsTree),
    vscode.window.registerTreeDataProvider('aiCompareStudio.prompts', promptsTree),
  );
  const refreshTrees = () => {
    agentsTree.refresh();
    void sessionsTree.refresh();
    void promptsTree.refresh();
  };
  controller.onSessionsChanged(() => void sessionsTree.refresh());
  registry.onChange(() => post({ type: 'providers', providers: registry.getCached() }));

  // ---- status bar ----
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'aiCompareStudio.openStudio';
  const setStatus = (running: boolean) => {
    status.text = running ? '$(sync~spin) AI Compare: running' : '$(split-horizontal) AI Compare';
    status.tooltip = running ? 'Agents are running. Click to open AI Compare Studio.' : 'Open AI Compare Studio';
  };
  setStatus(false);
  status.show();
  controller.onActivity(setStatus);
  context.subscriptions.push(status);

  // ---- commands ----
  const open = async (page?: PanelPage) => {
    await panel!.show(page);
  };
  const reg = (id: string, fn: (...a: never[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(`aiCompareStudio.${id}`, fn as (...a: unknown[]) => unknown));
  const cmd = async (name: string, page?: PanelPage) => {
    await open(page);
    await panel!.whenReady();
    panel!.post({ type: 'command', name });
  };
  const requireTrusted = (): boolean => {
    if (vscode.workspace.isTrusted) return true;
    void vscode.window
      .showWarningMessage('AI Compare Studio does not start agents in an untrusted workspace.', 'Manage Workspace Trust')
      .then((c) => c && vscode.commands.executeCommand('workbench.trust.manage'));
    return false;
  };

  reg('openStudio', () => open('compare'));
  reg('runSelectedAgents', async () => {
    if (requireTrusted()) await cmd('run', 'compare');
  });
  reg('compareActiveFile', async (uri?: vscode.Uri) => {
    const u = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!u) return void vscode.window.showInformationMessage('Open a file first.');
    await open('compare');
    await panel!.whenReady();
    const rel = vscode.workspace.asRelativePath(u, false);
    if (!vscode.workspace.getWorkspaceFolder(u)) controller.allowExternal(u.fsPath);
    panel!.post({ type: 'contextItems', items: [{ id: `f${Date.now().toString(36)}`, kind: 'file', path: rel, label: rel }] });
    panel!.post({ type: 'navigate', page: 'compare' });
  });
  reg('compareSelectedText', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.selection.isEmpty) return void vscode.window.showInformationMessage('Select some text first.');
    await open('compare');
    await panel!.whenReady();
    await controller.handle({ type: 'pickContext', kind: 'selection' });
    panel!.post({ type: 'promptText', text: 'Review the attached selection. Point out bugs, risks and improvements.', source: 'selection command', onlyIfEmpty: true } as ToWebview);
  });
  reg('compareGitDiff', async () => {
    await open('compare');
    await panel!.whenReady();
    await controller.handle({ type: 'pickContext', kind: 'gitDiff' });
    panel!.post({ type: 'promptText', text: 'Review the attached Git diff. Point out bugs, risks and missing tests.', source: 'diff command', onlyIfEmpty: true } as ToWebview);
  });
  reg('cancelAll', async () => {
    await orch.cancelAll();
    void vscode.window.showInformationMessage('All running agents were cancelled.');
  });
  reg('retryFailed', async () => {
    const id = controller.activeSessionId ?? (await store.list())[0]?.id;
    if (!id) return void vscode.window.showInformationMessage('There is no session to retry.');
    await controller.handle({ type: 'retry', sessionId: id });
  });
  reg('openSessionHistory', () => open('sessions'));
  reg('runJudge', () => cmd('judge', 'review'));
  reg('runCrossReview', () => cmd('crossReview', 'review'));
  reg('createWorktrees', () => open('worktrees'));
  reg('exportSession', async () => {
    let id = controller.activeSessionId;
    if (!id) {
      const list = await store.list();
      const pick = await vscode.window.showQuickPick(
        list.map((s) => ({ label: s.title, description: new Date(s.createdAt).toLocaleString(), id: s.id })),
        { title: 'Export which session?' },
      );
      id = pick?.id;
    }
    if (id) await controller.handle({ type: 'exportSession', sessionId: id, formats: ['markdown', 'json', 'html'] });
  });
  reg('manageAgents', () => open('agents'));
  reg('openSettings', () => open('settings'));
  reg('runDiagnostics', async () => {
    const report = await controller.diagnostics();
    channel.appendLine(report);
    channel.show(true);
    await host.openText('AI Compare Studio diagnostics.txt', report);
  });
  reg('refreshAgents', async () => {
    await registry.refresh();
    refreshTrees();
    post({ type: 'providers', providers: registry.getCached() });
  });
  reg('openSession', async (id: string) => {
    await open('compare');
    await panel!.whenReady();
    await controller.handle({ type: 'openSession', sessionId: id });
  });
  reg('usePrompt', async (id: string) => {
    await open('compare');
    await panel!.whenReady();
    await controller.handle({ type: 'libUse', id });
  });
  reg('deleteSession', async (item: { id?: string }) => {
    if (item?.id) await controller.handle({ type: 'deleteSession', sessionId: item.id });
  });

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('aiCompareStudio')) return;
      post({ type: 'settings', settings: settings() });
      void registry.refresh().then(() => {
        refreshTrees();
        post({ type: 'providers', providers: registry.getCached() });
      });
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void controller.init()),
  );

  // ---- startup work (does not block activation) ----
  const ready = (async () => {
    try {
      if (interrupted.length)
        vscode.window.showWarningMessage(`${interrupted.length} session(s) were interrupted when VS Code last stopped. Their agents are marked INTERRUPTED.`, 'Open history').then(
          (c) => c && vscode.commands.executeCommand('aiCompareStudio.openSessionHistory'),
          () => undefined,
        );
      const removed = await store.applyRetention(settings().sessions.retentionDays, Date.now(), (id) => orch.forgetSession(id));
      if (removed) logger.info(`Retention removed ${removed} old session(s).`);
      await registry.refresh();
      refreshTrees();
    } catch (e) {
      logger.error('startup work failed', e);
    }
  })();
  context.subscriptions.push({ dispose: () => void orch.cancelAll() });
  return { ready, webviewReady: () => panel.whenReady(), test: testMode ? { handle: (m) => controller.handle(m), posted: testPosted, dialogs: testDialogs, storageRoot } : undefined };
}

export function deactivate(): void {
  /* subscriptions clean up child processes through orch.cancelAll */
}
