import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const localesDir = join(__dirname, '../../../../web/src/lib/i18n/locales');

const FORMAT_FAQ = '0';
const PARAGRAPH_FAQ = '2';

function txtFaqAnswer(locale: string, faq: string): string {
  const landing = JSON.parse(
    readFileSync(join(localesDir, locale, 'landing.json'), 'utf8')
  );
  return landing.pages['convert-txt-to-anki'].faqs[faq].a;
}

function lastSentence(answer: string): string {
  const sentences = answer.split(/(?<=[.。])\s*/).filter(Boolean);
  return sentences[sentences.length - 1];
}

const localWords = [
  { locale: 'en', tab: 'Tab', dash: 'em dash' },
  { locale: 'ar', tab: 'Tab', dash: 'شرطة' },
  { locale: 'de', tab: 'Tab', dash: 'Geviertstrich' },
  { locale: 'es', tab: 'tabulador', dash: 'semirraya' },
  { locale: 'fr', tab: 'tabulation', dash: 'cadratin' },
  { locale: 'it', tab: 'Tab', dash: 'trattino' },
  { locale: 'ja', tab: 'タブ', dash: 'em ダッシュ' },
  { locale: 'nl', tab: 'Tab', dash: 'em-dash' },
  { locale: 'pl', tab: 'tabulator', dash: 'półpauz' },
  { locale: 'pt', tab: 'Tab', dash: 'meia-risca' },
  { locale: 'ru', tab: 'табуляци', dash: 'тире' },
  { locale: 'zh', tab: '制表符', dash: '破折号' },
];

describe('the text-file landing FAQ names Tab and the en and em dash in every language', () => {
  it.each(localWords)(
    '$locale: the paragraph answer names Tab and the dash',
    ({ locale, tab, dash }) => {
      const answer = txtFaqAnswer(locale, PARAGRAPH_FAQ);

      expect(answer).toContain(tab);
      expect(answer).toContain(dash);
    }
  );

  it.each(localWords)(
    '$locale: the format answer ends with the Tab line rule',
    ({ locale, tab }) => {
      const answer = txtFaqAnswer(locale, FORMAT_FAQ);

      expect(lastSentence(answer)).toContain(tab);
    }
  );
});
