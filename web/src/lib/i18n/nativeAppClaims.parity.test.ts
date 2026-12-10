import { describe, expect, it } from 'vitest';

type Copy = Record<string, string>;

const marketingModules = import.meta.glob('./locales/*/marketing.json', {
  eager: true,
}) as Record<string, { default: { nativeApp: Copy } }>;

const iosAppModules = import.meta.glob('./locales/*/iosApp.json', {
  eager: true,
}) as Record<string, { default: Copy }>;

const pricingModules = import.meta.glob('./locales/*/pricingtable.json', {
  eager: true,
}) as Record<string, { default: { faq: Record<string, { answer: string }> } }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];
const TRANSLATED_LANGS = LANGS.filter((lang) => lang !== 'en');

const ON_DEVICE_FORMATS = [
  'Markdown',
  'PDF',
  'Notion',
  'CSV',
  'OPML',
  'Kindle',
];
const IN_APP_PURCHASES = ['Day Pass', 'Week Pass', 'Semester Pass', 'Pro'];
const CHANGED_NATIVE_APP_KEYS = [
  'feature1Body',
  'faq1A',
  'faq2A',
  'faq5A',
] as const;

const nativeApp = (lang: string) =>
  marketingModules[`./locales/${lang}/marketing.json`].default.nativeApp;
const tooLarge = (lang: string) =>
  iosAppModules[`./locales/${lang}/iosApp.json`].default.tooLarge;
const pricingAppAnswer = (lang: string) =>
  pricingModules[`./locales/${lang}/pricingtable.json`].default.faq.q6.answer;

describe('the app page claims in every locale', () => {
  it.each(LANGS)('%s names the formats converted on the device', (lang) => {
    const body = nativeApp(lang).feature1Body;
    for (const format of ON_DEVICE_FORMATS) {
      expect(body).toContain(format);
    }
  });

  it.each(LANGS)('%s names every in-app purchase', (lang) => {
    const answer = nativeApp(lang).faq1A;
    for (const purchase of IN_APP_PURCHASES) {
      expect(answer).toContain(purchase);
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

  it.each(
    TRANSLATED_LANGS.flatMap((lang) =>
      CHANGED_NATIVE_APP_KEYS.map((key) => [lang, key] as const)
    )
  )('%s translates nativeApp.%s', (lang, key) => {
    expect(nativeApp(lang)[key]).not.toBe(nativeApp('en')[key]);
  });
});

describe('the too-large notice that links to the app', () => {
  it.each(LANGS)(
    '%s names only formats the app converts on the device',
    (lang) => {
      const notice = tooLarge(lang);
      for (const format of ['Markdown', 'PDF', 'Notion']) {
        expect(notice).toContain(format);
      }
    }
  );

  it.each(TRANSLATED_LANGS)('%s is translated', (lang) => {
    expect(tooLarge(lang)).not.toBe(tooLarge('en'));
  });
});

describe('the pricing page answer about the app', () => {
  it('says the app is free to download, not free outright', () => {
    const answer = pricingAppAnswer('en');
    expect(answer).not.toContain('free on the App Store');
    expect(answer).toContain('free to download');
  });

  it.each(LANGS)('%s names the formats converted on the device', (lang) => {
    const answer = pricingAppAnswer(lang);
    for (const format of ON_DEVICE_FORMATS) {
      expect(answer).toContain(format);
    }
  });

  it.each(TRANSLATED_LANGS)('%s is translated', (lang) => {
    expect(pricingAppAnswer(lang)).not.toBe(pricingAppAnswer('en'));
  });
});
