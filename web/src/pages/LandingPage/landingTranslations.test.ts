import { describe, expect, it } from 'vitest';
import { CONVERT_LANDING_PAGES } from '../ConvertLandingPage/convertLandingConfig';
import type { LandingCopy } from './types';
import { pageKeyFromPathname } from './pageKeyFromPathname';

type Tree = { [key: string]: string | Tree };

const NON_ENGLISH_LOCALES = [
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'nl',
  'pl',
  'pt',
  'ru',
];

const SAME_IN_EVERY_LANGUAGE = new Set([
  'PowerPoint',
  'Notion',
  'PDF',
  'Markdown',
  'HTML',
  'CSV',
  'Word',
  'Quizlet',
  'JPEG',
  'PNG',
  'WebP',
  'GIF',
  'HEIC',
]);

const SAME_IN_LOCALE = new Map([
  ['de', new Set(['Tags'])],
  ['fr', new Set(['Images', 'Tags'])],
  ['nl', new Set(['Tags', 'Subdecks'])],
  ['pt', new Set(['Tags'])],
]);

const PAGES_STILL_IN_ENGLISH = [
  'anki-for-japanese',
  'anki-from-medical-lecture-slides',
  'convert-apkg-to-csv',
  'convert-brainscape-to-anki',
  'convert-csv-to-anki',
  'convert-epub-to-anki',
  'convert-evernote-to-anki',
  'convert-excel-to-anki',
  'convert-google-docs-to-anki',
  'convert-google-sheets-to-anki',
  'convert-google-slides-to-anki',
  'convert-html-to-anki',
  'convert-kindle-to-anki',
  'convert-language-reactor-to-anki',
  'convert-lingvist-to-anki',
  'convert-markdown-to-anki',
  'convert-notion-tables-to-anki',
  'convert-notion-to-anki',
  'convert-obsidian-to-anki',
  'convert-onenote-to-anki',
  'convert-pdf-to-anki',
  'convert-pleco-to-anki',
  'convert-studystack-to-anki',
  'convert-word-to-anki',
  'convert-zorbi-to-anki',
  'goodnotes-to-anki',
  'nclex-anki',
  'nursing-flashcards',
  'powerpoint-to-anki',
];

const landingResources = import.meta.glob<Tree>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

function landingIn(locale: string): Tree {
  return landingResources[`../../lib/i18n/locales/${locale}/landing.json`];
}

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (typeof value === 'string') {
      out.set(path, value);
    } else {
      for (const [inner, text] of flatten(value, path)) out.set(inner, text);
    }
  }
  return out;
}

const english = flatten(landingIn('en'));

const isPageSection = (key: string) =>
  key.startsWith('pages.') && !/^pages\.[^.]+\.example\./.test(key);

function readsTheSameIn(locale: string, text: string): boolean {
  return (
    SAME_IN_EVERY_LANGUAGE.has(text) ||
    (SAME_IN_LOCALE.get(locale)?.has(text) ?? false)
  );
}

function sectionsStillInEnglish(locale: string): string[] {
  const localized = flatten(landingIn(locale));
  return [...english]
    .filter(
      ([key, text]) =>
        isPageSection(key) &&
        localized.get(key) === text &&
        !readsTheSameIn(locale, text)
    )
    .map(([key]) => key);
}

const copyModules = import.meta.glob<{ default: LandingCopy }>(
  ['./copy/*.ts', '!./copy/*.test.ts', '!./copy/ankiFidelityProof.ts'],
  { eager: true }
);

const ENGLISH_LANDING_COPIES = [
  ...Object.values(copyModules).map((mod) => mod.default),
  ...CONVERT_LANDING_PAGES.values(),
].filter((copy) => copy.htmlLang == null || copy.htmlLang === 'en');

const pageKeyOf = (copy: LandingCopy) => pageKeyFromPathname(copy.pathname);

function copyStrings(copy: LandingCopy): Array<[string, string]> {
  const page = `pages.${pageKeyOf(copy)}`;
  const out: Array<[string, string]> = [
    [`${page}.h1`, copy.h1],
    [`${page}.subhead`, copy.subhead],
  ];
  copy.steps?.forEach((step, idx) => {
    out.push([`${page}.steps.${idx}.title`, step.title]);
    out.push([`${page}.steps.${idx}.body`, step.body]);
  });
  copy.formats?.forEach((format, idx) => {
    out.push([`${page}.formats.${idx}`, format]);
  });
  if (copy.whatComesAcrossHeading != null) {
    out.push([`${page}.whatComesAcrossHeading`, copy.whatComesAcrossHeading]);
  }
  copy.whatComesAcross?.forEach((item, idx) => {
    out.push([`${page}.whatComesAcross.${idx}.title`, item.title]);
    out.push([`${page}.whatComesAcross.${idx}.body`, item.body]);
  });
  copy.faqs.forEach((faq, idx) => {
    out.push([`${page}.faqs.${idx}.q`, faq.q]);
    out.push([`${page}.faqs.${idx}.a`, faq.a]);
  });
  copy.relatedLinks?.forEach((link, idx) => {
    out.push([`${page}.relatedLinks.${idx}`, link.label]);
  });
  if (copy.ctaLabel != null) out.push([`${page}.ctaLabel`, copy.ctaLabel]);
  return out;
}

describe('landing page translations', () => {
  it.each(ENGLISH_LANDING_COPIES.map((copy) => [copy.pathname, copy]))(
    'keeps the English strings for %s equal to the prerendered copy',
    (_, copy) => {
      const drifted = copyStrings(copy).filter(
        ([key, text]) => english.has(key) && english.get(key) !== text
      );
      expect(drifted).toEqual([]);
    }
  );

  it.each(NON_ENGLISH_LOCALES)(
    'translates every landing page section it has in %s',
    (locale) => {
      expect(sectionsStillInEnglish(locale)).toEqual([]);
    }
  );

  it.each(NON_ENGLISH_LOCALES)(
    'has every landing page key English has in %s',
    (locale) => {
      const localized = flatten(landingIn(locale));
      const missing = [...english.keys()].filter(
        (key) => key.startsWith('pages.') && !localized.has(key)
      );
      expect(missing).toEqual([]);
    }
  );

  it('lists exactly the pages that still show English sections', () => {
    const pagesWithUntranslatedSections = ENGLISH_LANDING_COPIES.filter(
      (copy) => copyStrings(copy).some(([key]) => !english.has(key))
    )
      .map(pageKeyOf)
      .sort();
    expect(pagesWithUntranslatedSections).toEqual(PAGES_STILL_IN_ENGLISH);
  });

  it('only lets the list of pages still in English shrink', () => {
    expect(PAGES_STILL_IN_ENGLISH.length).toBeLessThanOrEqual(29);
  });

  it.each(NON_ENGLISH_LOCALES)(
    'keeps the same placeholders as English on every landing page key in %s',
    (locale) => {
      const localized = flatten(landingIn(locale));
      const placeholders = (text: string) =>
        (text.match(/\{\{[^}]*\}\}/g) ?? []).sort();
      const mismatched = [...english]
        .filter(([key]) => key.startsWith('pages.') && localized.has(key))
        .filter(
          ([key, text]) =>
            placeholders(localized.get(key) ?? '').join('|') !==
            placeholders(text).join('|')
        )
        .map(([key]) => key);
      expect(mismatched).toEqual([]);
    }
  );
});
