import type { ContextItemRef } from '../core/types';

/** Everything the controller needs from VS Code. The real implementation lives in extension.ts; tests use a fake. */
export interface HostApi {
  workspace(): { id: string; name: string; root: string } | undefined;
  isTrusted(): boolean;
  /** The file the user last looked at (works while the studio has focus and for custom editors). Opens it from disk if needed and may ask which open file to use. */
  currentFile(): Promise<{ path?: string; relPath?: string; text: string; language?: string; selectedText?: string } | undefined>;
  activeEditor(): { path?: string; relPath?: string; text: string; language?: string; selectedText?: string } | undefined;
  pickPaths(kind: 'files' | 'folder'): Promise<string[]>;
  openPromptFile(): Promise<{ path: string; text: string } | undefined>;
  savePromptFile(text: string): Promise<string | undefined>;
  saveTextFile(defaultName: string, text: string): Promise<string | undefined>;
  openJsonFile(): Promise<string | undefined>;
  confirm(o: { message: string; detail?: string; ok: string }): Promise<boolean>;
  notify(level: 'info' | 'warn' | 'error', text: string, action?: { label: string; run: () => void }): void;
  copy(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  openText(title: string, content: string, language?: string): Promise<void>;
  openFile(path: string): Promise<void>;
  openFolderWindow(path: string): Promise<void>;
  revealInOs(path: string): Promise<void>;
  diff(leftTitle: string, left: string, rightTitle: string, right: string, title: string): Promise<void>;
  openTerminal(name: string, typedCommand: string): void;
  promptInput(o: { title: string; value?: string; prompt?: string }): Promise<string | undefined>;
  pickFile(title: string): Promise<string | undefined>;
  updateSetting(key: string, value: unknown): Promise<void>;
  openSettingsUi(): void;
  showOutput(): void;
  getState<T>(key: string, fallback: T): T;
  setState(key: string, value: unknown): Promise<void>;
}

export type { ContextItemRef };
