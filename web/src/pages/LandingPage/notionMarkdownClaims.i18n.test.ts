import { describe, expect, it } from 'vitest';

type Tree = { [key: string]: string | Tree };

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
];

const landingResources = import.meta.glob<Tree>(
  '../../lib/i18n/locales/*/landing.json',
  { eager: true, import: 'default' }
);

const searchResources = import.meta.glob<Tree>(
  '../../lib/i18n/locales/*/search.json',
  { eager: true, import: 'default' }
);

function at(tree: Tree, path: string): string | Tree {
  return path
    .split('.')
    .reduce<string | Tree>(
      (node, key) => (typeof node === 'string' ? node : node[key]),
      tree
    );
}

function text(tree: Tree, path: string): string {
  const value = at(tree, path);
  expect(typeof value).toBe('string');
  return value as string;
}

function texts(tree: Tree, path: string): string[] {
  const value = at(tree, path);
  if (typeof value === 'string') return [value];
  return Object.values(value).flatMap((child) =>
    typeof child === 'string' ? [child] : Object.values(child).map(String)
  );
}

const LINK_WORD: Record<string, string> = {
  en: 'link',
  de: 'link',
  es: 'enlace',
  fr: 'lien',
  it: 'link',
  ja: 'リンク',
  nl: 'link',
  pl: 'link',
  pt: 'link',
  ru: 'ссылк',
  zh: '链接',
};

const PASTE_WORD: Record<string, string> = {
  en: 'paste',
  de: 'füge',
  es: 'pega',
  fr: 'colle',
  it: 'incoll',
  ja: '貼',
  nl: 'plak',
  pl: 'wklej',
  pt: 'cole',
  ru: 'встав',
  zh: '粘贴',
};

const landingIn = (locale: string) =>
  landingResources[`../../lib/i18n/locales/${locale}/landing.json`];

const connectButtonIn = (locale: string) =>
  text(
    searchResources[`../../lib/i18n/locales/${locale}/search.json`],
    'connect.connectButton'
  );

describe.each(LOCALES)('Notion and Markdown landing claims in %s', (locale) => {
  const landing = landingIn(locale);

  it.each([
    'pages.notion-to-anki.faqs.1.a',
    'pages.convert-notion-to-anki.faqs.0.a',
  ])('names the Connect to Notion button in %s', (path) => {
    expect(text(landing, path)).toContain(connectButtonIn(locale));
  });

  it.each([
    'pages.notion-to-anki.faqs.3.a',
    'pages.convert-notion-toggles-to-anki.steps.1.body',
    'pages.convert-notion-to-anki.faqs.3.a',
    'pages.convert-notion-export-to-anki.faqs.0.a',
  ])('sends Notion users back to 2anki, not to a link, in %s', (path) => {
    expect(text(landing, path)).toContain('2anki');
  });

  it('promises no page link on convert/notion-to-anki', () => {
    const subhead = text(landing, 'pages.convert-notion-to-anki.subhead');
    expect(subhead.toLowerCase()).not.toContain(LINK_WORD[locale]);
    expect(subhead).toContain('.apkg');
  });

  it.each([
    'pages.notion-to-anki.subhead',
    'pages.convert-notion-toggles-to-anki.subhead',
    'pages.convert-notion-toggles-to-anki.formats.0',
  ])('promises no page link in %s', (path) => {
    expect(text(landing, path).toLowerCase()).not.toContain(LINK_WORD[locale]);
  });

  it.each([
    'pages.convert-notion-tables-to-anki.subhead',
    'pages.convert-notion-export-to-anki.faqs.0.a',
  ])('asks no Notion user to paste a page or link in %s', (path) => {
    const copy = text(landing, path).toLowerCase();
    expect(copy).not.toContain(LINK_WORD[locale]);
    expect(copy).not.toContain(PASTE_WORD[locale]);
    expect(copy).toContain('notion');
  });

  it('tells Markdown users to start the file with a # heading', () => {
    expect(text(landing, 'pages.markdown-to-anki.faqs.0.a')).toContain('#');
  });

  it('says a file with bullet cards does not read its Q: lines', () => {
    const answer = text(landing, 'pages.markdown-to-anki.faqs.1.a');
    expect(answer.split('Q:').length - 1).toBe(2);
  });

  it('lists only what Markdown brings across', () => {
    const across = texts(landing, 'pages.markdown-to-anki.whatComesAcross');
    expect(across.some((line) => line.includes('![](image.png)'))).toBe(true);
    expect(across.filter((line) => line.includes('$'))).toEqual([]);
    expect(across.filter((line) => line.includes('Notion'))).toEqual([]);
    expect(across).toHaveLength(8);
  });
});
