import { memo, useMemo } from 'react';
import { renderMarkdown } from '../markdown';
import { send } from '../vscode';

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className="md"
      // The HTML was produced by marked and then sanitised by DOMPurify (scripts, forms, images, styles and links removed).
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const btn = (e.target as HTMLElement).closest('button[data-copy]');
        if (btn) {
          const code = btn.closest('.codeblock')?.querySelector('code')?.textContent ?? '';
          send({ type: 'copy', text: code });
        }
      }}
    />
  );
});
