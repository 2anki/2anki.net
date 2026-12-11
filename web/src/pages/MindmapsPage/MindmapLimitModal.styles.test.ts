import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const LIMIT_PAGE_CSS = readFileSync(
  fileURLToPath(new URL('../LimitPage/LimitPage.module.css', import.meta.url)),
  'utf8'
);

const MODAL_RULES = new Map([
  [
    'page',
    ['max-width: 860px;', 'margin: 0 auto;', 'padding: 4rem 1.5rem 5rem;'],
  ],
  ['header', ['text-align: center;', 'margin-bottom: 3rem;']],
  [
    'heading',
    [
      'font-size: clamp(1.5rem, 4vw, 2.25rem);',
      'font-weight: var(--font-bold);',
      'color: var(--color-text-primary);',
      'margin: 0 0 0.75rem;',
      'letter-spacing: var(--tracking-tight);',
      'line-height: 1.2;',
    ],
  ],
  [
    'subheading',
    [
      'font-size: var(--text-lg);',
      'color: var(--color-text-secondary);',
      'margin: 0;',
      'line-height: var(--leading-relaxed);',
    ],
  ],
]);

function rulesFor(className: string): string[][] {
  const selector = new RegExp(
    `(^|[\\s,}])\\.${className}\\s*\\{([^}]*)\\}`,
    'g'
  );
  return Array.from(LIMIT_PAGE_CSS.matchAll(selector), (match) =>
    match[2]
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  );
}

describe('LimitPage.module.css classes the mind map limit modal uses', () => {
  it.each([...MODAL_RULES])(
    'keeps .%s as the one rule the modal was built on',
    (className, declarations) => {
      expect(rulesFor(className)).toEqual([declarations]);
    }
  );
});
