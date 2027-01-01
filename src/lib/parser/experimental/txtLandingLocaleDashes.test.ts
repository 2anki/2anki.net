import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const localesDir = join(__dirname, '../../../../web/src/lib/i18n/locales');

const PARAGRAPH_FAQ = '2';

function paragraphAnswer(locale: string): string {
  const landing = JSON.parse(
    readFileSync(join(localesDir, locale, 'landing.json'), 'utf8')
  );
  return landing.pages['convert-txt-to-anki'].faqs[PARAGRAPH_FAQ].a;
}

const enAndEmDash: Record<string, string> = {
  ar: 'بشرطة قصيرة أو طويلة',
  de: 'Halbgeviert- oder Geviertstrich',
  en: 'an en or em dash',
  es: 'una semirraya o una raya',
  fr: 'tiret demi-cadratin ou cadratin',
  it: 'trattino medio o lungo',
  ja: 'en ダッシュ、em ダッシュ',
  nl: 'en- of em-dash',
  pl: 'półpauzą lub pauzą',
  pt: 'meia-risca ou travessão',
  ru: 'коротким либо длинным тире',
  zh: '短、长破折号',
};

describe('the text-file paragraph answer names both the en and the em dash', () => {
  it('has a dash phrase for every locale folder', () => {
    const localeFolders = readdirSync(localesDir)
      .filter((entry) => statSync(join(localesDir, entry)).isDirectory())
      .sort();

    expect(Object.keys(enAndEmDash).sort()).toEqual(localeFolders);
  });

  it.each(Object.entries(enAndEmDash))(
    '%s: the paragraph answer names the en and the em dash',
    (locale, dashes) => {
      expect(paragraphAnswer(locale)).toContain(dashes);
    }
  );
});
