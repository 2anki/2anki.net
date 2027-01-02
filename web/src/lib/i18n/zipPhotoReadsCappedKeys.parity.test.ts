import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from './supportedLanguages';
import { pluralFormsFor } from '../../test/pluralForms';

const errors = import.meta.glob('./locales/*/errors.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function photoReadsCapped(lang: string): Record<string, unknown> {
  const upload = record(errors[`./locales/${lang}/errors.json`].default.upload);
  return record(upload.zip_photo_reads_capped);
}

describe('zip photo read cap notice i18n key parity', () => {
  it.each(
    SUPPORTED_LANGUAGES.flatMap((lang) =>
      ['month', 'zip'].map((limit) => [lang, limit])
    )
  )(
    '%s defines the %s cap plural forms with {{count}}, {{read}} and {{cap}}',
    (lang, limit) => {
      const keys = photoReadsCapped(lang);
      for (const suffix of pluralFormsFor(lang)) {
        const value = keys[`${limit}_${suffix}`];
        expect(typeof value).toBe('string');
        expect(value).toContain('{{count}}');
        expect(value).toContain('{{read}}');
        expect(value).toContain('{{cap}}');
        expect(value).not.toMatch(/[–—]/);
      }
    }
  );

  it.each(SUPPORTED_LANGUAGES)(
    '%s defines the plural forms for reads that could not be checked with {{count}}',
    (lang) => {
      const keys = photoReadsCapped(lang);
      for (const suffix of pluralFormsFor(lang)) {
        const value = keys[`unavailable_${suffix}`];
        expect(typeof value).toBe('string');
        expect(value).toContain('{{count}}');
        expect(value).not.toMatch(/[–—]/);
      }
    }
  );
});
