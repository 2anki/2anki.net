// @vitest-environment jsdom
import i18next from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LANGUAGE_STORAGE_KEY,
  LANGUAGE_ENDONYMS,
  SUPPORTED_LANGUAGES,
  createLanguageDetector,
  createLocaleBackend,
  createI18nInitOptions,
  initI18n,
  localeBackend,
  type LocaleLoaders,
} from './index';
import { dateLocaleFor } from '../dateLocale';

function setNavigatorLanguages(languages: string[]) {
  Object.defineProperty(window.navigator, 'language', {
    value: languages[0],
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'languages', {
    value: languages,
    configurable: true,
  });
}

function setNavigatorLanguage(language: string) {
  setNavigatorLanguages([language]);
}

async function detectLanguage(): Promise<string> {
  const instance = i18next.createInstance();
  await instance
    .use(localeBackend)
    .use(createLanguageDetector())
    .init(createI18nInitOptions());
  return instance.resolvedLanguage ?? instance.language;
}

const englishNamespaces = Object.keys(
  createI18nInitOptions().resources?.en ?? {}
);

function germanLoaders(
  load: () => Promise<{ default: Record<string, unknown> } | undefined>
): LocaleLoaders {
  return Object.fromEntries(
    englishNamespaces.map((namespace) => [
      `./locales/de/${namespace}.json`,
      load,
    ])
  ) as LocaleLoaders;
}

async function initGermanWith(loaders: LocaleLoaders) {
  const instance = i18next.createInstance();
  await instance
    .use(createLocaleBackend(loaders))
    .init({ ...createI18nInitOptions(), lng: 'de' });
  return instance;
}

describe('i18n language detection', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('resolves a de-DE browser to German with empty storage', async () => {
    localStorage.clear();
    setNavigatorLanguage('de-DE');
    expect(await detectLanguage()).toBe('de');
  });

  it('falls back to English for an unsupported browser language', async () => {
    localStorage.clear();
    setNavigatorLanguage('ko-KR');
    expect(await detectLanguage()).toBe('en');
  });

  it('prefers a stored language over the browser language', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'de');
    setNavigatorLanguage('en-US');
    expect(await detectLanguage()).toBe('de');
  });

  it('offers Simplified Chinese in the picker under its endonym', () => {
    expect(SUPPORTED_LANGUAGES).toContain('zh');
    expect(LANGUAGE_ENDONYMS.zh).toBe('简体中文');
  });

  it.each(['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN', 'zh-SG', 'zh-Hans-HK'])(
    'resolves a %s browser to Simplified Chinese',
    async (browserLanguage) => {
      localStorage.clear();
      setNavigatorLanguage(browserLanguage);
      expect(await detectLanguage()).toBe('zh');
    }
  );

  it.each(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW', 'zh_TW'])(
    'keeps a %s browser on English instead of Simplified Chinese',
    async (browserLanguage) => {
      localStorage.clear();
      setNavigatorLanguage(browserLanguage);
      expect(await detectLanguage()).toBe('en');
    }
  );

  it('moves a Traditional Chinese browser on to its next supported language', async () => {
    localStorage.clear();
    setNavigatorLanguages(['zh-TW', 'ja-JP', 'en-US']);
    expect(await detectLanguage()).toBe('ja');
  });

  it.each([
    [['zh-TW', 'zh', 'en-US', 'en'], 'en'],
    [['zh-HK', 'zh', 'ja-JP'], 'ja'],
  ])(
    'skips the bare zh a Traditional Chinese browser %j reports after its region',
    async (browserLanguages, expected) => {
      localStorage.clear();
      setNavigatorLanguages(browserLanguages);
      expect(await detectLanguage()).toBe(expected);
    }
  );

  it('keeps Simplified Chinese for a Traditional Chinese browser that chose it', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'zh');
    setNavigatorLanguage('zh-TW');
    expect(await detectLanguage()).toBe('zh');
  });

  it('offers Arabic in the picker under its endonym', () => {
    expect(SUPPORTED_LANGUAGES).toContain('ar');
    expect(LANGUAGE_ENDONYMS.ar).toBe('العربية');
  });

  it.each(['ar', 'ar-EG', 'ar-SA', 'ar-MA', 'ar_AE'])(
    'resolves a %s browser to Arabic',
    async (browserLanguage) => {
      localStorage.clear();
      setNavigatorLanguage(browserLanguage);
      expect(await detectLanguage()).toBe('ar');
    }
  );

  it('keeps a stored English choice on an Arabic browser', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    setNavigatorLanguage('ar-EG');
    expect(await detectLanguage()).toBe('en');
  });

  it('keeps resolving other browser languages as before', async () => {
    localStorage.clear();
    setNavigatorLanguages(['pt-BR', 'en-US']);
    expect(await detectLanguage()).toBe('pt');
  });
});

describe('i18n empty translations', () => {
  it('renders an empty translation as empty instead of the English fallback', async () => {
    const instance = i18next.createInstance();
    await instance
      .use(localeBackend)
      .init({ ...createI18nInitOptions(), lng: 'ja' });
    expect(instance.t('ankify:subscriptions.zeroScannedPrefix')).toBe('');
  });
});

describe('i18n locale loading', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('bundles only English into the first load', () => {
    const options = createI18nInitOptions();
    expect(Object.keys(options.resources ?? {})).toEqual(['en']);
    expect(options.ns).toEqual(englishNamespaces);
  });

  it('loads only the detected language before resolving init', async () => {
    localStorage.clear();
    setNavigatorLanguage('de-DE');
    const instance = await initI18n(i18next.createInstance());

    expect(instance.t('language.label')).toBe('Sprache');
    expect(instance.hasResourceBundle('de', 'landing')).toBe(true);
    expect(instance.hasResourceBundle('fr', 'common')).toBe(false);
  });

  it('loads the date-fns locale with the language before the switch completes', async () => {
    const instance = i18next.createInstance();
    await instance
      .use(localeBackend)
      .init({ ...createI18nInitOptions(), lng: 'en' });
    expect(dateLocaleFor('nl')).toBeUndefined();

    await instance.changeLanguage('nl');

    expect(dateLocaleFor('nl')?.code).toBe('nl');
  });

  it.each(SUPPORTED_LANGUAGES.filter((language) => language !== 'en'))(
    'loads %s through the locale backend and renders its own strings',
    async (language) => {
      const own = await import(`./locales/${language}/common.json`);
      const instance = i18next.createInstance();
      await instance
        .use(localeBackend)
        .init({ ...createI18nInitOptions(), lng: language });

      expect(instance.resolvedLanguage).toBe(language);
      expect(instance.t('language.label')).toBe(own.default.language.label);
      expect(instance.hasResourceBundle(language, 'landing')).toBe(true);
    }
  );

  it('loads another language on demand when the user switches', async () => {
    const instance = i18next.createInstance();
    await instance
      .use(localeBackend)
      .init({ ...createI18nInitOptions(), lng: 'en' });
    expect(instance.hasResourceBundle('fr', 'common')).toBe(false);

    await instance.changeLanguage('fr');

    expect(instance.resolvedLanguage).toBe('fr');
    expect(instance.t('language.label')).toBe('Langue');
  });

  it('keeps showing English when a locale chunk fails to load', async () => {
    const instance = await initGermanWith(
      germanLoaders(() =>
        Promise.reject(
          new TypeError('Failed to fetch dynamically imported module')
        )
      )
    );

    expect(instance.resolvedLanguage).toBe('en');
    expect(instance.t('language.label')).toBe('Language');
  });

  it('keeps showing English when a locale chunk resolves to nothing', async () => {
    const instance = await initGermanWith(
      germanLoaders(() => Promise.resolve(undefined))
    );

    expect(instance.resolvedLanguage).toBe('en');
    expect(instance.t('language.label')).toBe('Language');
  });

  it('falls back to English for a key a locale does not have', async () => {
    const instance = await initGermanWith(
      germanLoaders(() =>
        Promise.resolve({ default: { language: { label: 'Sprache' } } })
      )
    );

    expect(instance.t('language.label')).toBe('Sprache');
    expect(instance.t('language.picker')).toBe('Language');
  });
});
