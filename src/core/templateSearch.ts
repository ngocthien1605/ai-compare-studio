import type { PromptTemplate } from './types';

/** Case-insensitive search over title, category, tags and body. All words must match. */
export function searchTemplates(list: PromptTemplate[], query: string): PromptTemplate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((t) => {
    const hay = `${t.title} ${t.category} ${t.tags.join(' ')} ${t.body}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
