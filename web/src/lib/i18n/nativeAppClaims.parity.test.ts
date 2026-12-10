import { describe, expect, it } from 'vitest';

type NativeAppCopy = Record<string, string>;

const modules = import.meta.glob('./locales/*/marketing.json', {
  eager: true,
}) as Record<string, { default: { nativeApp: NativeAppCopy } }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

const ON_DEVICE_FORMATS = [
  'Markdown',
  'PDF',
  'Notion',
  'CSV',
  'OPML',
  'Kindle',
];

const nativeApp = (lang: string) =>
  modules[`./locales/${lang}/marketing.json`].default.nativeApp;

describe('the app page claims in every locale', () => {
  it.each(LANGS)('%s names the formats converted on the device', (lang) => {
    const body = nativeApp(lang).feature1Body;
    for (const format of ON_DEVICE_FORMATS) {
      expect(body).toContain(format);
    }
  });

  it.each(LANGS)(
    '%s lists Anki → Notion among the sign-in features',
    (lang) => {
      expect(nativeApp(lang).faq2A).toContain('Anki → Notion');
    }
  );

  it.each(LANGS)(
    '%s says the Mac version comes from the Mac App Store',
    (lang) => {
      expect(nativeApp(lang).faq5A).toContain('Mac App Store');
    }
  );
});
