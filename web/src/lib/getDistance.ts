import { formatDistance } from 'date-fns';
import { dateLocaleFor } from './dateLocale';
import i18n from './i18n';

export const getDistance = (date: Date | string): string =>
  formatDistance(new Date(date), new Date(), {
    addSuffix: true,
    locale: dateLocaleFor(i18n.language ?? ''),
  });
