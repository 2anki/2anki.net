import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';
import type { LandingCopy } from './types';

const LOCALES = [
  'en',
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'nl',
  'pl',
  'pt',
  'ru',
  'zh',
] as const;

const EXAMPLE_FIELDS = ['back', 'deck', 'extra', 'front', 'noteType'];

const ANKI_NOTE_TYPES = new Set([
  'Basic',
  'Basic (and reversed card)',
  'Basic (type in the answer)',
  'Cloze',
]);

type PageExamples = Map<string, Record<string, string>>;

function examplesFor(locale: string): PageExamples {
  const landing = JSON.parse(
    readFileSync(
      join(__dirname, '../../lib/i18n/locales', locale, 'landing.json'),
      'utf8'
    )
  ) as { pages: Record<string, { example?: Record<string, string> }> };
  const examples: PageExamples = new Map();
  for (const [slug, page] of Object.entries(landing.pages)) {
    if (page.example != null) examples.set(slug, page.example);
  }
  return examples;
}

const copyModules = import.meta.glob<{ default: LandingCopy }>(
  ['./copy/*.ts', '!./copy/*.test.ts', '!./copy/ankiFidelityProof.ts'],
  { eager: true }
);

const LANDING_PAGE_KEYS = new Set(
  [
    ...Object.values(copyModules).map((mod) => mod.default),
    ...CONVERT_LANDING_PAGES.values(),
  ].map((copy) => copy.pathname.replace(/^\//, '').replace(/\//g, '-'))
);

const EN_EXAMPLES = examplesFor('en');

describe('landing page example cards', () => {
  it('gives the pages where the generic anatomy card is wrong their own card', () => {
    expect(EN_EXAMPLES.has('nursing-flashcards')).toBe(true);
    expect(EN_EXAMPLES.has('anki-for-japanese')).toBe(true);
    expect(EN_EXAMPLES.has('convert-kindle-to-anki')).toBe(true);
  });

  it('shows the Kindle example as a Basic card with the book and author', () => {
    expect(EN_EXAMPLES.get('convert-kindle-to-anki')).toEqual({
      deck: 'My Clippings::The Wealth of Nations',
      noteType: 'Basic',
      front:
        'The greatest improvement in the productive powers of labour seems to have been the effects of the division of labour.',
      back: 'The Wealth of Nations',
      extra: 'Adam Smith',
    });
  });

  it('keys every example to a landing page that exists', () => {
    const orphans = [...EN_EXAMPLES.keys()].filter(
      (slug) => !LANDING_PAGE_KEYS.has(slug)
    );
    expect(orphans).toEqual([]);
  });

  it.each([...EN_EXAMPLES])(
    '%s names a built-in Anki note type',
    (_, example) => {
      expect(ANKI_NOTE_TYPES.has(example.noteType)).toBe(true);
    }
  );

  describe.each(LOCALES)('%s', (locale) => {
    const examples = examplesFor(locale);

    it('has an example for exactly the pages en has', () => {
      expect([...examples.keys()].sort()).toEqual(
        [...EN_EXAMPLES.keys()].sort()
      );
    });

    it.each([...EN_EXAMPLES.keys()])(
      'fills every field of the %s example',
      (slug) => {
        const example = examples.get(slug) ?? {};
        expect(Object.keys(example).sort()).toEqual(EXAMPLE_FIELDS);
        for (const field of EXAMPLE_FIELDS) {
          expect(example[field]?.trim().length).toBeGreaterThan(0);
        }
      }
    );

    it.each([...EN_EXAMPLES])(
      'keeps the %s note type as Anki names it',
      (slug, enExample) => {
        expect(examples.get(slug)?.noteType).toBe(enExample.noteType);
      }
    );

    it('writes no interpolation braces or em dashes into an example', () => {
      const offenders = [...examples].flatMap(([slug, example]) =>
        Object.entries(example)
          .filter(([, text]) => text.includes('{{') || text.includes('—'))
          .map(([field]) => `${slug}.${field}`)
      );
      expect(offenders).toEqual([]);
    });
  });
});
