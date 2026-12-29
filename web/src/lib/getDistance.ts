import { formatDistance, type Locale } from 'date-fns';
import { de } from 'date-fns/locale/de';
import { es } from 'date-fns/locale/es';
import { fr } from 'date-fns/locale/fr';
import { it } from 'date-fns/locale/it';
import { ja } from 'date-fns/locale/ja';
import { nl } from 'date-fns/locale/nl';
import { pl } from 'date-fns/locale/pl';
import { ptBR } from 'date-fns/locale/pt-BR';
import { ru } from 'date-fns/locale/ru';
import { zhCN } from 'date-fns/locale/zh-CN';
import i18n, { type SupportedLanguage } from './i18n';

// English is date-fns' built-in default, so it needs no entry. A new web
// language adds one row here; an unmapped language falls back to English.
const DATE_FNS_LOCALES = new Map<string, Locale>([
  ['de', de],
  ['es', es],
  ['fr', fr],
  ['it', it],
  ['ja', ja],
  ['nl', nl],
  ['pl', pl],
  ['pt', ptBR],
  ['ru', ru],
  ['zh', zhCN],
] satisfies [Exclude<SupportedLanguage, 'en'>, Locale][]);

const appDateLocale = (): Locale | undefined => {
  const baseLanguage = i18n.language?.split('-')[0] ?? '';
  return DATE_FNS_LOCALES.get(baseLanguage);
};

export const getDistance = (date: Date | string): string =>
  formatDistance(new Date(date), new Date(), {
    addSuffix: true,
    locale: appDateLocale(),
  });
