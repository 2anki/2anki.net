import { initTestI18n } from './lib/i18n/testI18n';

initTestI18n();

if (typeof document !== 'undefined') {
  await import('./setupDomTests');
}
