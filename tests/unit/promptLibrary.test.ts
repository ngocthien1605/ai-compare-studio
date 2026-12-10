import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_TEMPLATES, PromptLibrary, searchTemplates } from '../../src/core/promptLibrary';

let dir: string;
let lib: PromptLibrary;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-lib-'));
  lib = new PromptLibrary(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('prompt library', () => {
  it('ships the built-in templates, including the D365 F&O and Azure ones', async () => {
    const all = await lib.list();
    expect(all.filter((t) => t.builtin)).toHaveLength(14);
    const titles = all.map((t) => t.title);
    expect(titles).toEqual(expect.arrayContaining(['X++ code review', 'Azure architecture', 'Security review', 'Implementation comparison']));
  });

  it('only uses the seven documented variables in built-in templates', async () => {
    const known = new Set(['workspaceName', 'currentFile', 'selectedText', 'gitBranch', 'taskDescription', 'language', 'framework']);
    for (const t of await lib.list()) for (const m of t.body.matchAll(/\{\{\s*([\w:.-]+)\s*\}\}/g)) expect(known.has(m[1]!), t.title + ' uses {{' + m[1] + '}}').toBe(true);
  });

  it('creates, edits, favorites, duplicates and deletes custom templates, and keeps them across instances', async () => {
    const t = await lib.upsert({ title: 'Mine', category: 'Custom', tags: ['x'], body: 'Hello {{language}}' });
    expect(t.builtin).toBe(false);
    const edited = await lib.upsert({ id: t.id, title: 'Mine 2', category: 'Custom', tags: [], body: 'Changed' });
    expect(edited.id).toBe(t.id);
    expect(await lib.toggleFavorite(t.id)).toBe(true);
    const copy = await lib.duplicate(t.id);
    expect(copy!.id).not.toBe(t.id);
    const again = new PromptLibrary(dir);
    const list = await again.list();
    expect(list.find((x) => x.id === t.id)).toMatchObject({ title: 'Mine 2', favorite: true });
    expect(await lib.delete(t.id)).toBe(true);
    expect((await lib.list()).some((x) => x.id === t.id)).toBe(false);
  });

  it('does not delete or overwrite built-in templates', async () => {
    const builtin = (await lib.list()).find((t) => t.builtin)!;
    expect(await lib.delete(builtin.id)).toBe(false);
    await expect(lib.upsert({ id: builtin.id, title: 'Changed', category: 'x', tags: [], body: 'y' })).rejects.toThrow(/read-only/);
    expect((await lib.get(builtin.id))!.title).toBe(builtin.title);
  });

  it('exports and imports custom templates as JSON and rejects bad files', async () => {
    await lib.upsert({ title: 'Exported', category: 'Custom', tags: [], body: 'body' });
    const json = await lib.exportJson();
    const other = new PromptLibrary(fs.mkdtempSync(path.join(os.tmpdir(), 'acs-lib2-')));
    expect(await other.importJson(json)).toBe(1);
    expect((await other.list()).some((t) => t.title === 'Exported')).toBe(true);
    await expect(other.importJson('{"nope":true}')).rejects.toThrow();
    await expect(other.importJson('not json')).rejects.toThrow();
  });

  it('searches title, category, tags and body, case-insensitively', async () => {
    const all = await lib.list();
    expect(searchTemplates(all, 'x++').length).toBeGreaterThan(0);
    expect(searchTemplates(all, 'SECURITY').length).toBeGreaterThan(0);
    expect(searchTemplates(all, 'zzzz-not-there')).toEqual([]);
    expect(searchTemplates(all, '  ')).toBe(all);
  });

  it('built-in templates use real line breaks, not the two characters backslash and n', () => {
    for (const tpl of BUILTIN_TEMPLATES) expect(tpl.body, tpl.title).not.toContain('\\n');
  });
});
