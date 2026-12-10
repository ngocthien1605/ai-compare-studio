import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { ToWebview } from '../shared/protocol';

export type PanelPage = 'compare' | 'sessions' | 'review' | 'worktrees' | 'agents' | 'library' | 'settings';

export function getNonce(): string {
  return randomBytes(16).toString('base64');
}

/** The editor-area Webview. One instance; it is revealed instead of duplicated. */
export class StudioPanel {
  private panel: vscode.WebviewPanel | undefined;
  private ready: Promise<void> = Promise.resolve();
  private resolveReady: (() => void) | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly onMessage: (m: unknown) => void,
    private readonly onReadyCb: () => void,
  ) {}

  get isOpen(): boolean {
    return !!this.panel;
  }

  async show(page?: PanelPage): Promise<void> {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
    } else {
      this.ready = new Promise<void>((r) => (this.resolveReady = r));
      const webviewRoot = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
      this.panel = vscode.window.createWebviewPanel('aiCompareStudio.studio', 'AI Compare Studio', vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [webviewRoot],
      });
      this.panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icons', 'activity.svg');
      this.panel.webview.html = this.html(this.panel.webview, webviewRoot);
      this.panel.webview.onDidReceiveMessage(
        (m: unknown) => {
          if (typeof m === 'object' && m !== null && (m as { type?: string }).type === 'ready') {
            this.resolveReady?.();
            this.onReadyCb();
          }
          this.onMessage(m);
        },
        undefined,
        this.disposables,
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
        this.disposables.splice(0).forEach((d) => d.dispose());
      });
    }
    if (page) {
      await this.ready;
      this.post({ type: 'navigate', page });
    }
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  post(m: ToWebview): void {
    void this.panel?.webview.postMessage(m);
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private html(webview: vscode.Webview, root: vscode.Uri): string {
    const nonce = getNonce();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, 'index.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, 'index.css'));
    // No inline script, no eval, no remote content. Styles come from the extension folder only.
    const csp = `default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>AI Compare Studio</title>
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
