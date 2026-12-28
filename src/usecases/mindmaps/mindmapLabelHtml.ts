import { markdownToInlineHTML } from '../../lib/markdown';
import { escapeHtml } from '../../lib/notion-render/escape';

// Markdown and the card sanitiser cost about 3 seconds a megabyte of label on
// the server process. A node label is a phrase; past this length it is shown
// as text, which keeps the free and subscriber node caps under a second.
export const MAX_MARKDOWN_LABEL_CHARS = 2_000;

export function mindmapLabelHtml(label: string): string {
  if (label.length > MAX_MARKDOWN_LABEL_CHARS) return escapeHtml(label);
  return markdownToInlineHTML(label);
}
