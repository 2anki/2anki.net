import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/*.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const LANGS = [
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

function strings(lang: string, namespace: string): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string') out.push(node);
    else if (node != null && typeof node === 'object') {
      Object.values(node).forEach(walk);
    }
  };
  walk(modules[`./locales/${lang}/${namespace}.json`]?.default);
  return out;
}

function read(lang: string, namespace: string, key: string): string {
  let node: unknown = modules[`./locales/${lang}/${namespace}.json`]?.default;
  for (const part of key.split('.')) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  if (typeof node !== 'string') {
    throw new Error(`${lang}/${namespace}:${key} is missing`);
  }
  return node;
}

describe('export and PDF terms', () => {
  it.each(['common', 'errors'])(
    'uses エクスポート for export in ja %s, not 書き出し',
    (namespace) => {
      expect(
        strings('ja', namespace).filter((s) => s.includes('書き出'))
      ).toEqual([]);
    }
  );

  it('uses エクスポート for export in ja marketing, not 書き出し', () => {
    expect(
      strings('ja', 'marketing').filter((s) => s.includes('書き出'))
    ).toEqual([]);
  });

  it.each([
    'pages.convert-html-to-anki.faqs.3.q',
    'pages.convert-html-to-anki.faqs.3.a',
    'pages.convert-apkg-to-csv.faqs.0.q',
    'pages.convert-apkg-to-csv.faqs.1.a',
  ])(
    'uses エクスポート where 2anki or Notion exports in ja landing %s',
    (key) => {
      const text = read('ja', 'landing', key);
      expect(text).toContain('エクスポート');
      expect(text).not.toContain('書き出');
    }
  );

  it.each(['common', 'aiGift', 'landing'])(
    'writes PDF in capitals in nl %s',
    (namespace) => {
      expect(
        strings('nl', namespace).filter((s) => /(?<![.\w{/])pdf(?!\w)/.test(s))
      ).toEqual([]);
    }
  );
});

describe('Photo to Deck read error', () => {
  it.each(LANGS)('says what to try next in %s', (lang) => {
    const sentences = read(lang, 'tools', 'photo.readError')
      .split(/[.。]/)
      .map((s) => s.trim())
      .filter(Boolean);
    expect(sentences).toHaveLength(2);
  });
});
