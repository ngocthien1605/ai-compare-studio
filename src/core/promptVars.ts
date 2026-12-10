export const PROMPT_VARIABLES = ['workspaceName', 'currentFile', 'selectedText', 'gitBranch', 'taskDescription', 'language', 'framework'] as const;
export type PromptVariable = (typeof PROMPT_VARIABLES)[number];

export interface ResolvedPrompt {
  text: string;
  /** variables that were replaced */
  used: string[];
  /** placeholders left in the text: unknown names, or known names without a value */
  unresolved: string[];
}

const RE = /\{\{\s*([A-Za-z][A-Za-z0-9_:.-]*)\s*\}\}/g;

/**
 * Replace {{name}} placeholders with values. Only the fixed variable list is supported. Anything else
 * (for example {{ENV:API_KEY}}) is left untouched and reported as unresolved: environment variables are never expanded.
 * Values are inserted literally and are not scanned again, so a value that contains {{x}} cannot trigger more expansion.
 */
export function resolvePrompt(template: string, values: Partial<Record<string, string>>): ResolvedPrompt {
  const used = new Set<string>();
  const unresolved = new Set<string>();
  const text = template.replace(RE, (whole, name: string) => {
    if (!(PROMPT_VARIABLES as readonly string[]).includes(name)) {
      unresolved.add(name);
      return whole;
    }
    const v = values[name];
    if (v === undefined || v === '') {
      unresolved.add(name);
      return whole;
    }
    used.add(name);
    return v;
  });
  return { text, used: [...used], unresolved: [...unresolved] };
}
