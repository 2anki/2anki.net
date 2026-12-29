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

const landingIn = (locale: string) =>
  landingResources[`../../lib/i18n/locales/${locale}/landing.json`];

const connectButtonIn = (locale: string) =>
  text(
    searchResources[`../../lib/i18n/locales/${locale}/search.json`],
    'connect.connectButton'
  );

describe.each(LOCALES)('Notion and Markdown landing claims in %s', (locale) => {
  const landing = landingIn(locale);

  it('names the Connect to Notion button on notion-to-anki', () => {
    expect(text(landing, 'pages.notion-to-anki.faqs.1.a')).toContain(
      connectButtonIn(locale)
    );
  });

  it.each([
    'pages.notion-to-anki.faqs.3.a',
    'pages.convert-notion-toggles-to-anki.steps.1.body',
  ])('sends Notion users back to 2anki, not to a link, in %s', (path) => {
    expect(text(landing, path)).toContain('2anki');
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
  });
});
