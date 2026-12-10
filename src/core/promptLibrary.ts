import * as path from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../infrastructure/storage/jsonStore';
import { shortId } from './hash';
import type { PromptTemplate } from './types';

const T0 = '2026-01-01T00:00:00.000Z';

const BUILTIN_SOURCE: Omit<PromptTemplate, 'favorite' | 'builtin' | 'updatedAt'>[] = [
  {
    id: 'general-compare',
    title: 'General AI comparison',
    category: 'General',
    tags: ['compare'],
    body: '{{taskDescription}}\n\nAnswer clearly and concisely. State your assumptions and mark anything you are not sure about.',
  },
  {
    id: 'architecture-design',
    title: 'Architecture design',
    category: 'Architecture',
    tags: ['design', 'architecture'],
    body: 'Design a solution for the following requirement.\n\nRequirement:\n{{taskDescription}}\n\nCover: context and constraints, proposed architecture (components and data flow), key decisions with alternatives and trade-offs, security and compliance, operations and cost, risks, and a phased delivery plan. Workspace: {{workspaceName}}.',
  },
  {
    id: 'code-review',
    title: 'Code review',
    category: 'Review',
    tags: ['review', 'code'],
    body: 'Review the following code in {{currentFile}} ({{language}}).\n\n{{selectedText}}\n\nList problems by severity (bug, security, performance, maintainability). For each: where, why it matters, and a concrete fix. Do not praise; do not rewrite everything.',
  },
  {
    id: 'security-review',
    title: 'Security review',
    category: 'Review',
    tags: ['security'],
    body: 'Perform a security review of {{currentFile}} / the attached context.\n\nCheck: input validation, authentication and authorisation, secrets handling, injection, unsafe deserialisation, dependency risk, logging of sensitive data, and least privilege. Give each finding a severity, a short proof of concept idea (no weaponised code) and a fix.',
  },
  {
    id: 'bug-investigation',
    title: 'Bug investigation',
    category: 'Troubleshooting',
    tags: ['bug', 'debug'],
    body: 'Investigate this problem.\n\nSymptom:\n{{taskDescription}}\n\nGive the most likely causes ranked by probability, the evidence that would confirm each one, the quickest check for each, and then the fix. Do not guess silently: say what you need to see.',
  },
  {
    id: 'root-cause-analysis',
    title: 'Root cause analysis',
    category: 'Troubleshooting',
    tags: ['rca', 'incident'],
    body: 'Write a root cause analysis for this incident.\n\nDescription:\n{{taskDescription}}\n\nUse: timeline, impact, direct cause, contributing factors (5 whys), what worked, what failed, corrective actions with owners, and preventive measures.',
  },
  {
    id: 'implementation-compare',
    title: 'Implementation comparison',
    category: 'Implementation',
    tags: ['implement', 'worktree'],
    body: 'Implement the following change in this repository ({{workspaceName}}, branch {{gitBranch}}).\n\nTask:\n{{taskDescription}}\n\nRules: keep the change small and focused, follow the existing code style, add or update tests, do not touch unrelated files, and finish with a short summary of what you changed and how to verify it.',
  },
  {
    id: 'azure-architecture',
    title: 'Azure architecture',
    category: 'Azure',
    tags: ['azure', 'architecture'],
    body: 'Propose an Azure architecture for:\n{{taskDescription}}\n\nInclude: services chosen and why, network and identity (managed identities, Key Vault), data stores, messaging (Service Bus / Event Grid), observability (Application Insights), resilience, estimated cost drivers, and what you would NOT use. Mention Microsoft Foundry only where it fits.',
  },
  {
    id: 'd365fo-functional',
    title: 'D365FO functional analysis',
    category: 'Dynamics 365',
    tags: ['d365fo', 'functional'],
    body: 'Analyse this Dynamics 365 Finance and Operations requirement from a functional point of view.\n\nRequirement:\n{{taskDescription}}\n\nCover: standard functionality that already covers it (name the modules and forms), gaps, configuration vs customisation, data setup, security roles, process flow, test scenarios and open questions for the customer.',
  },
  {
    id: 'd365fo-technical',
    title: 'D365FO technical analysis',
    category: 'Dynamics 365',
    tags: ['d365fo', 'technical', 'xpp'],
    body: 'Analyse this requirement technically for Dynamics 365 Finance and Operations.\n\nRequirement:\n{{taskDescription}}\n\nName the exact tables, classes and extension points you would use (for example Chain of Command on a named class or method, event handlers, data entities), what needs a new object, performance and locking concerns, upgrade impact, and how you would test it.',
  },
  {
    id: 'xpp-code-review',
    title: 'X++ code review',
    category: 'Dynamics 365',
    tags: ['xpp', 'review'],
    body: 'Review this X++ code from {{currentFile}}:\n\n{{selectedText}}\n\nCheck: set-based operations vs row loops, select statements and indexes, transaction scope (ttsbegin/ttscommit), Chain of Command correctness (next call), no overlayering, labels, error handling with Global::error / checkFailed, SysOperation or batch patterns, and best-practice rule violations.',
  },
  {
    id: 'power-platform',
    title: 'Power Platform solution design',
    category: 'Power Platform',
    tags: ['powerplatform', 'dataverse'],
    body: 'Design a Power Platform solution for:\n{{taskDescription}}\n\nCover: apps (canvas / model-driven), Dataverse tables and relationships, security model, flows and when to use plugins instead, ALM (solutions, environments, pipelines), licensing impact and limits you must plan for.',
  },
  {
    id: 'documentation',
    title: 'Documentation generation',
    category: 'Documentation',
    tags: ['docs'],
    body: 'Write documentation for {{currentFile}} / the attached context in {{language}}.\n\nProduce: purpose, how to use it (with an example), inputs and outputs, error cases, and any assumptions. Keep it accurate to the code; mark unknowns instead of inventing behaviour.',
  },
  {
    id: 'research-fact-check',
    title: 'Research and fact-checking',
    category: 'Research',
    tags: ['research', 'facts'],
    body: 'Research the following question:\n{{taskDescription}}\n\nGive a short answer first. Then list each factual claim with how sure you are, what source type would confirm it, and what you could not verify. Separate facts from opinions.',
  },
];

export const BUILTIN_TEMPLATES: PromptTemplate[] = BUILTIN_SOURCE.map((t) => ({ ...t, favorite: false, builtin: true, updatedAt: T0 }));

const ImportSchema = z.object({
  version: z.literal(1),
  templates: z
    .array(
      z.object({
        id: z.string().max(80).optional(),
        title: z.string().min(1).max(120),
        category: z.string().max(60).default('Imported'),
        tags: z.array(z.string().max(40)).max(20).default([]),
        body: z.string().max(100000),
      }),
    )
    .max(500),
});

interface StoreFile {
  custom: PromptTemplate[];
  favorites: string[];
}

/** Local prompt library: built-in templates plus the user's own, stored in one JSON file. No network. */
export class PromptLibrary {
  private data: StoreFile = { custom: [], favorites: [] };
  private loaded = false;
  constructor(private readonly root: string) {}
  private get file(): string {
    return path.join(this.root, 'prompts.json');
  }
  private async load(): Promise<void> {
    if (this.loaded) return;
    this.data = (await readJson<StoreFile>(this.file)) ?? { custom: [], favorites: [] };
    this.loaded = true;
  }
  private async save(): Promise<void> {
    await writeJsonAtomic(this.file, this.data);
  }
  async list(): Promise<PromptTemplate[]> {
    await this.load();
    const fav = new Set(this.data.favorites);
    return [...BUILTIN_TEMPLATES, ...this.data.custom].map((t) => ({ ...t, favorite: fav.has(t.id) }));
  }
  async get(id: string): Promise<PromptTemplate | undefined> {
    return (await this.list()).find((t) => t.id === id);
  }
  /** Create or update a custom template. Built-in templates cannot be overwritten; duplicate them instead. */
  async upsert(t: Pick<PromptTemplate, 'title' | 'category' | 'tags' | 'body'> & { id?: string }): Promise<PromptTemplate> {
    await this.load();
    if (t.id && BUILTIN_TEMPLATES.some((b) => b.id === t.id)) throw new Error('Built-in templates are read-only. Duplicate it to edit.');
    const existing = t.id ? this.data.custom.find((c) => c.id === t.id) : undefined;
    const next: PromptTemplate = {
      id: existing?.id ?? t.id ?? `user-${shortId(3)}`,
      title: t.title,
      category: t.category || 'General',
      tags: t.tags,
      body: t.body,
      favorite: false,
      builtin: false,
      updatedAt: new Date().toISOString(),
    };
    this.data.custom = existing ? this.data.custom.map((c) => (c.id === next.id ? next : c)) : [...this.data.custom, next];
    await this.save();
    return next;
  }
  async delete(id: string): Promise<boolean> {
    await this.load();
    const before = this.data.custom.length;
    this.data.custom = this.data.custom.filter((c) => c.id !== id);
    this.data.favorites = this.data.favorites.filter((f) => f !== id);
    await this.save();
    return this.data.custom.length < before;
  }
  async toggleFavorite(id: string): Promise<boolean> {
    await this.load();
    const has = this.data.favorites.includes(id);
    this.data.favorites = has ? this.data.favorites.filter((f) => f !== id) : [...this.data.favorites, id];
    await this.save();
    return !has;
  }
  async duplicate(id: string): Promise<PromptTemplate | undefined> {
    const src = await this.get(id);
    return src ? this.upsert({ title: `${src.title} (copy)`, category: src.category, tags: src.tags, body: src.body }) : undefined;
  }
  async exportJson(): Promise<string> {
    await this.load();
    return JSON.stringify({ version: 1, templates: this.data.custom.map(({ id, title, category, tags, body }) => ({ id, title, category, tags, body })) }, null, 2);
  }
  async importJson(text: string): Promise<number> {
    const parsed = ImportSchema.parse(JSON.parse(text));
    let n = 0;
    for (const t of parsed.templates) {
      await this.upsert({ title: t.title, category: t.category, tags: t.tags, body: t.body });
      n++;
    }
    return n;
  }
}

export { searchTemplates } from './templateSearch';
