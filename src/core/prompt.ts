import type { ContextMode } from './types';
import { sha256 } from './hash';

export interface ComposeInput {
  userPrompt: string;
  /** Serialized attached context (see context.ts). Empty when nothing is attached. */
  contextText?: string;
  /** Instructions shared by every agent. Must be shown to the user and stored in the snapshot. */
  sharedInstructions?: string;
  /** Only used when the user enabled per-agent instructions. */
  agentInstructions?: string;
  contextMode?: ContextMode;
}

export interface Composed {
  text: string;
  hash: string;
  transformations: string[];
}

/**
 * Build the exact text sent to one agent. Without context or extra instructions the result is the user prompt unchanged,
 * so identical prompts really are identical across agents.
 */
export function composePrompt(i: ComposeInput): Composed {
  const parts: string[] = [];
  const transformations: string[] = [];
  if (i.sharedInstructions?.trim()) {
    parts.push(i.sharedInstructions.trim());
    transformations.push('Shared instructions prepended.');
  }
  if (i.contextText?.trim()) {
    parts.push(i.contextText.trim());
    transformations.push('Attached context included.');
  }
  parts.push(parts.length ? `<task>\n${i.userPrompt}\n</task>` : i.userPrompt);
  if (i.agentInstructions?.trim()) {
    parts.push(`[Instructions for this agent only]\n${i.agentInstructions.trim()}`);
    transformations.push('Agent-specific instructions appended.');
  }
  const text = parts.join('\n\n');
  return { text, hash: sha256(text), transformations };
}
