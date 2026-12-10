import type { ToHostMessage, ToWebview } from '../../src/shared/protocol';

interface VsCodeApi {
  postMessage(m: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

let api: VsCodeApi | undefined;
export function vscode(): VsCodeApi {
  if (!api) {
    // Outside VS Code (browser harness used for UI checks) fall back to a stub that talks to window.__harness.
    api =
      typeof acquireVsCodeApi === 'function'
        ? acquireVsCodeApi()
        : {
            postMessage: (m) => (window as unknown as { __harnessPost?: (m: unknown) => void }).__harnessPost?.(m),
            getState: () => undefined,
            setState: () => undefined,
          };
  }
  return api;
}

/** Send a message to the extension host. Types come from the same zod schema that validates it there. */
export function send(m: ToHostMessage): void {
  vscode().postMessage(m);
}

const KNOWN = new Set([
  'init',
  'providers',
  'sessions',
  'session',
  'runPatch',
  'preview',
  'contextItems',
  'contextManifest',
  'promptText',
  'library',
  'settings',
  'repo',
  'toast',
  'diagnostics',
  'navigate',
  'busy',
  'command',
]);

/** Light validation of host messages: unknown shapes are ignored rather than trusted. */
export function onHostMessage(fn: (m: ToWebview) => void): () => void {
  const h = (e: MessageEvent) => {
    const d = e.data as { type?: unknown } | null;
    if (d && typeof d === 'object' && typeof d.type === 'string' && KNOWN.has(d.type)) fn(d as ToWebview);
  };
  window.addEventListener('message', h);
  return () => window.removeEventListener('message', h);
}
