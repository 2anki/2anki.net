import type { Locale } from 'date-fns';
import type { SupportedLanguage } from './i18n';

type DateLocaleLoader = () => Promise<Locale>;

const DATE_LOCALE_LOADERS = new Map<string, DateLocaleLoader>([
  ['de', () => import('date-fns/locale/de').then((mod) => mod.de)],
  ['es', () => import('date-fns/locale/es').then((mod) => mod.es)],
  ['fr', () => import('date-fns/locale/fr').then((mod) => mod.fr)],
  ['it', () => import('date-fns/locale/it').then((mod) => mod.it)],
  ['ja', () => import('date-fns/locale/ja').then((mod) => mod.ja)],
  ['nl', () => import('date-fns/locale/nl').then((mod) => mod.nl)],
  ['pl', () => import('date-fns/locale/pl').then((mod) => mod.pl)],
  ['pt', () => import('date-fns/locale/pt-BR').then((mod) => mod.ptBR)],
  ['ru', () => import('date-fns/locale/ru').then((mod) => mod.ru)],
  ['zh', () => import('date-fns/locale/zh-CN').then((mod) => mod.zhCN)],
  ['ar', () => import('date-fns/locale/ar-SA').then((mod) => mod.arSA)],
] satisfies [Exclude<SupportedLanguage, 'en'>, DateLocaleLoader][]);

const loadedDateLocales = new Map<string, Locale>();
const dateLocaleLoads = new Map<string, Promise<void>>();

const baseLanguage = (language: string): string => language.split('-')[0];

export const dateLocaleFor = (language: string): Locale | undefined =>
  loadedDateLocales.get(baseLanguage(language));

export function loadDateLocale(language: string): Promise<void> {
  const base = baseLanguage(language);
  const load = DATE_LOCALE_LOADERS.get(base);
  if (load == null || loadedDateLocales.has(base)) {
    return Promise.resolve();
  }
  const inFlight = dateLocaleLoads.get(base);
  if (inFlight != null) {
    return inFlight;
  }
  const loading = load().then(
    (locale) => {
      loadedDateLocales.set(base, locale);
      dateLocaleLoads.delete(base);
    },
    (error: unknown) => {
      dateLocaleLoads.delete(base);
      console.warn('date-fns locale failed to load', base, error);
    }
  );
  dateLocaleLoads.set(base, loading);
  return loading;
}
