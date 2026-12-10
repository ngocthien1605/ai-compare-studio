import * as vscode from 'vscode';
import type { ProviderStatus, PromptTemplate, SessionSummary } from '../core/types';

export class AgentsTree implements vscode.TreeDataProvider<ProviderStatus> {
  private readonly ev = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.ev.event;
  constructor(private readonly get: () => ProviderStatus[]) {}
  refresh(): void {
    this.ev.fire();
  }
  getTreeItem(p: ProviderStatus): vscode.TreeItem {
    const item = new vscode.TreeItem(p.displayName);
    const icon =
      p.health.state === 'ready'
        ? 'check'
        : p.health.state === 'unverified'
          ? 'question'
          : p.health.state === 'disabled'
            ? 'circle-slash'
            : p.health.state === 'missing'
              ? 'circle-outline'
              : 'warning';
    item.iconPath = new vscode.ThemeIcon(icon);
    item.description = p.installed ? `${p.version ?? ''} · ${p.auth.state}` : 'not installed';
    const md = new vscode.MarkdownString(`**${p.displayName}**\n\n${p.health.message}\n\nAuth: ${p.auth.detail}${p.executablePath ? '\n\nPath: ' + p.executablePath : ''}`);
    item.tooltip = md;
    item.command = { command: 'aiCompareStudio.manageAgents', title: 'Manage Agents' };
    return item;
  }
  getChildren(): ProviderStatus[] {
    return this.get();
  }
}

export class SessionsTree implements vscode.TreeDataProvider<SessionSummary> {
  private readonly ev = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.ev.event;
  private cache: SessionSummary[] = [];
  constructor(private readonly load: () => Promise<SessionSummary[]>) {}
  async refresh(): Promise<void> {
    this.cache = (await this.load()).slice(0, 25);
    this.ev.fire();
  }
  getTreeItem(s: SessionSummary): vscode.TreeItem {
    const item = new vscode.TreeItem(s.title, vscode.TreeItemCollapsibleState.None);
    item.description = `${s.agents.join(', ')} · ${new Date(s.createdAt).toLocaleString()}`;
    item.tooltip = s.promptPreview;
    item.contextValue = 'session';
    item.iconPath = new vscode.ThemeIcon(s.interrupted ? 'warning' : s.mode === 'implement' ? 'git-branch' : 'comment-discussion');
    item.command = { command: 'aiCompareStudio.openSession', title: 'Open Session', arguments: [s.id] };
    return item;
  }
  getChildren(): SessionSummary[] {
    return this.cache;
  }
}

type PromptNode = { kind: 'category'; name: string } | { kind: 'template'; t: PromptTemplate };

export class PromptsTree implements vscode.TreeDataProvider<PromptNode> {
  private readonly ev = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.ev.event;
  private cache: PromptTemplate[] = [];
  constructor(private readonly load: () => Promise<PromptTemplate[]>) {}
  async refresh(): Promise<void> {
    this.cache = await this.load();
    this.ev.fire();
  }
  getTreeItem(n: PromptNode): vscode.TreeItem {
    if (n.kind === 'category') {
      const i = new vscode.TreeItem(n.name, vscode.TreeItemCollapsibleState.Collapsed);
      i.iconPath = new vscode.ThemeIcon(n.name === 'Favorites' ? 'star-full' : 'folder');
      return i;
    }
    const i = new vscode.TreeItem(n.t.title);
    i.description = n.t.tags.join(', ');
    i.tooltip = n.t.body.slice(0, 400);
    i.iconPath = new vscode.ThemeIcon('note');
    i.command = { command: 'aiCompareStudio.usePrompt', title: 'Use Prompt', arguments: [n.t.id] };
    return i;
  }
  getChildren(n?: PromptNode): PromptNode[] {
    if (!n) {
      const cats = [...new Set(this.cache.map((t) => t.category))].sort();
      const fav = this.cache.some((t) => t.favorite) ? ['Favorites'] : [];
      return [...fav, ...cats].map((name) => ({ kind: 'category', name }));
    }
    if (n.kind === 'category') return this.cache.filter((t) => (n.name === 'Favorites' ? t.favorite : t.category === n.name)).map((t) => ({ kind: 'template', t }));
    return [];
  }
}
