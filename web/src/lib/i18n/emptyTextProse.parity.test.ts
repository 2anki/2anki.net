import { describe, expect, it } from 'vitest';

const common = import.meta.glob('./locales/*/common.json', {
  eager: true,
}) as Record<string, { default: { upload: { form: Record<string, string> } } }>;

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

function emptyTextProse(lang: string): string {
  return common[`./locales/${lang}/common.json`].default.upload.form
    .emptyTextProse;
}

describe('upload.form.emptyTextProse', () => {
  it.each(LANGS)('exists in %s with the docs link tag', (lang) => {
    expect(emptyTextProse(lang)).toMatch(/<problemsLink>.+<\/problemsLink>/);
  });

  it.each(LANGS)('takes the button label as a placeholder in %s', (lang) => {
    expect(emptyTextProse(lang).split('{{button}}')).toHaveLength(2);
    expect(emptyTextProse(lang)).not.toContain('Make cards with AI');
  });
});
