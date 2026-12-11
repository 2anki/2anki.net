// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { emitAnswersPages, emitLandingPages } from './prerenderLandingPages';
import {
  SCRIPT_BREAKOUT,
  parseStructuredDataScripts,
} from '../src/test/structuredDataScripts';

vi.mock('../src/pages/LandingPage/copy/markdown', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../src/pages/LandingPage/copy/markdown')
    >();
  const { SCRIPT_BREAKOUT: breakout } =
    await import('../src/test/structuredDataScripts');
  return {
    default: {
      ...original.default,
      faqs: [{ q: `Question ${breakout}`, a: `Answer ${breakout}` }],
    },
  };
});

vi.mock('../src/pages/AnswersPage/answersConfig', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../src/pages/AnswersPage/answersConfig')
    >();
  const { SCRIPT_BREAKOUT: breakout } =
    await import('../src/test/structuredDataScripts');
  const base = original.ANSWERS_PAGES.get('word-to-anki')!;
  return {
    ...original,
    ANSWERS_PAGES: new Map([
      [
        'word-to-anki',
        {
          ...base,
          title: `Title ${breakout}`,
          faqs: [{ q: `Question ${breakout}`, a: `Answer ${breakout}` }],
        },
      ],
    ]),
  };
});

const SOURCE_INDEX = `<!DOCTYPE html>
<html lang="en">
<head>
  <link rel="canonical" href="https://2anki.net" />
  <title>Create Anki Flashcards - 2anki.net</title>
  <meta name="description" content="Original description">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let buildDir: string;

beforeEach(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-jsonld-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

function pageAt(files: string[], suffix: string): string {
  const file = files.find((path) => path.endsWith(suffix));
  if (file == null) {
    throw new Error(`no prerendered page ends with ${suffix}`);
  }
  return readFileSync(file, 'utf8');
}

describe('prerendered structured data with a closing script tag in the copy', () => {
  it('keeps a landing page FAQ inert', () => {
    const html = pageAt(
      emitLandingPages(buildDir),
      'markdown-to-anki/index.html'
    );
    const parsed = parseStructuredDataScripts(html);

    expect(parsed.structuredData).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: `Question ${SCRIPT_BREAKOUT}`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Answer ${SCRIPT_BREAKOUT}`,
            },
          },
        ],
      },
    ]);
    expect(parsed.otherScriptCount).toBe(0);
  });

  it('keeps an answers page article and FAQ inert', () => {
    const html = pageAt(
      emitAnswersPages(buildDir),
      'answers/word-to-anki/index.html'
    );
    const parsed = parseStructuredDataScripts(html);

    expect(parsed.structuredData).toHaveLength(2);
    expect(parsed.structuredData[0]).toMatchObject({
      '@type': 'Article',
      headline: `Title ${SCRIPT_BREAKOUT}`,
    });
    expect(parsed.structuredData[1]).toMatchObject({
      '@type': 'FAQPage',
      mainEntity: [
        {
          name: `Question ${SCRIPT_BREAKOUT}`,
          acceptedAnswer: { text: `Answer ${SCRIPT_BREAKOUT}` },
        },
      ],
    });
    expect(parsed.otherScriptCount).toBe(0);
  });
});
