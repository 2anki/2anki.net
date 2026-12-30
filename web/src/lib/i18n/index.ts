import i18n, {
  type BackendModule,
  type i18n as I18n,
  type InitOptions,
  type ReadCallback,
  type Resource,
  type ResourceLanguage,
} from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import {
  FALLBACK_LANGUAGE,
  followAppLanguage,
  setRouteDocumentLanguage,
} from './documentLanguage';
import { routeDocumentLanguage } from './routeLanguage';
import { trackLocaleLoad } from './localeChunkFailure';
import { loadDateLocale } from '../dateLocale';
import {
  BROWSER_LANGUAGES_DETECTOR,
  browserLanguagesDetector,
} from './browserLanguages';

export const SUPPORTED_LANGUAGES = [
  'en',
  'de',
  'es',
  'ja',
  'fr',
  'pt',
  'ru',
  'it',
  'nl',
  'pl',
  'zh',
] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

// Native language names (endonyms) shown in the picker. Endonyms are the same
// regardless of the viewer's language, so they need no translation keys.
export const LANGUAGE_ENDONYMS: Record<SupportedLanguage, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  ja: '日本語',
  fr: 'Français',
  pt: 'Português',
  ru: 'Русский',
  it: 'Italiano',
  nl: 'Nederlands',
  pl: 'Polski',
  zh: '简体中文',
};

export const LANGUAGE_STORAGE_KEY = '2anki-language';

// Every locale namespace file under ./locales/<lang>/<namespace>.json is loaded
// automatically. To add a surface's strings, drop a new <namespace>.json into
// each language folder and reference it with t('<namespace>:key') — no edit to
// this file is required, which lets parallel work add namespaces without
// colliding here. English ships in the first load; every other language is
// fetched as its own chunk (grouped in vite.config.ts) only when it is used.
type LocaleModule = { default: ResourceLanguage } | undefined;
export type LocaleLoaders = Record<string, () => Promise<LocaleModule>>;

const englishModules = import.meta.glob<{ default: ResourceLanguage }>(
  './locales/en/*.json',
  { eager: true }
);

const otherLocaleLoaders: LocaleLoaders = import.meta.glob<{
  default: ResourceLanguage;
}>(['./locales/*/*.json', '!./locales/en/*.json']);

const englishNamespaces: Readonly<ResourceLanguage> = Object.fromEntries(
  Object.entries(englishModules).flatMap(([path, mod]) => {
    const namespace = /\/([^/]+)\.json$/.exec(path)?.[1];
    return namespace == null ? [] : [[namespace, mod.default]];
  })
);

export function createLocaleBackend(loaders: LocaleLoaders): BackendModule {
  return {
    type: 'backend',
    init() {},
    read(language: string, namespace: string, callback: ReadCallback) {
      const load = loaders[`./locales/${language}/${namespace}.json`];
      if (load == null) {
        callback(null, {});
        return;
      }
      Promise.all([trackLocaleLoad(load), loadDateLocale(language)]).then(
        ([mod]) => {
          if (mod?.default == null) {
            callback(
              new Error(`locale ${language}/${namespace} is empty`),
              null
            );
            return;
          }
          callback(null, mod.default);
        },
        (error: Error) => callback(error, null)
      );
    },
  };
}

export const localeBackend = createLocaleBackend(otherLocaleLoaders);

export function createI18nInitOptions(): InitOptions {
  const resources: Resource = { en: { ...englishNamespaces } };
  return {
    resources,
    ns: Object.keys(englishNamespaces),
    partialBundledLanguages: true,
    defaultNS: 'common',
    fallbackNS: 'common',
    fallbackLng: 'en',
    supportedLngs: [...SUPPORTED_LANGUAGES],
    nonExplicitSupportedLngs: true,
    load: 'languageOnly',
    returnEmptyString: true,
    detection: {
      order: ['localStorage', BROWSER_LANGUAGES_DETECTOR],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
      caches: ['localStorage'],
    },
    interpolation: {
      escapeValue: false,
    },
  };
}

export function createLanguageDetector(): LanguageDetector {
  const detector = new LanguageDetector();
  detector.addDetector(browserLanguagesDetector);
  return detector;
}

export async function initI18n(instance: I18n = i18n): Promise<I18n> {
  if (instance.isInitialized) {
    return instance;
  }

  await instance
    .use(localeBackend)
    .use(createLanguageDetector())
    .use(initReactI18next)
    .init(createI18nInitOptions());
  setRouteDocumentLanguage(
    routeDocumentLanguage(
      globalThis.location?.pathname ?? '/',
      instance.resolvedLanguage ?? FALLBACK_LANGUAGE
    )
  );
  followAppLanguage(instance);

  return instance;
}

export default i18n;
