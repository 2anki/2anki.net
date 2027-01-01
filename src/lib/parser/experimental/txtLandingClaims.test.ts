import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import FallbackParser from './FallbackParser';
import CardOption from '../Settings/CardOption';

const localesDir = join(__dirname, '../../../../web/src/lib/i18n/locales');
const locales = readdirSync(localesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const FORMAT_FAQ = '0';
const PARAGRAPH_FAQ = '2';

function txtFaqAnswer(locale: string, faq: string): string {
  const landing = JSON.parse(
    readFileSync(join(localesDir, locale, 'landing.json'), 'utf8')
  );
  return landing.pages['convert-txt-to-anki'].faqs[faq].a;
}

interface AcceptedSeparator {
  line: string;
  englishName: string;
  symbolInEveryLanguage?: string;
}

const acceptedSeparators: AcceptedSeparator[] = [
  {
    line: 'Mitochondria - the powerhouse of the cell',
    englishName: "' - '",
    symbolInEveryLanguage: ' - ',
  },
  {
    line: 'Mitochondria = the powerhouse of the cell',
    englishName: "' = '",
    symbolInEveryLanguage: ' = ',
  },
  { line: 'Mitochondria\tthe powerhouse of the cell', englishName: 'a Tab' },
  {
    line: 'Mitochondria: the powerhouse of the cell',
    englishName: 'a colon',
  },
  {
    line: 'Mitochondria::the powerhouse of the cell',
    englishName: '::',
    symbolInEveryLanguage: '::',
  },
  {
    line: 'Mitochondria：the powerhouse of the cell',
    englishName: 'a full-width colon',
    symbolInEveryLanguage: '：',
  },
  {
    line: 'Mitochondria – the powerhouse of the cell',
    englishName: 'en or em dash',
  },
  {
    line: 'Mitochondria — the powerhouse of the cell',
    englishName: 'en or em dash',
  },
];

function cardsFromTxt(contents: string) {
  const parser = new FallbackParser([
    { name: 'notes.txt', contents: Buffer.from(contents) },
  ]);
  return parser
    .run(new CardOption({}))
    .flatMap((deck) => deck.cards)
    .map((card) => ({ front: card.name, back: card.back }));
}

const prose = [
  'Cells are the basic unit of life and every organism is made of them.',
  'Inside each cell, many small structures do different jobs for it.',
  'Some of them turn food into the energy that the cell needs to live.',
  'Others build proteins or carry material from one place to another.',
];

describe('the separators the text-file landing page lists', () => {
  it.each([
    ["' - '", 'Mitochondria - the powerhouse of the cell'],
    ["' = '", 'Mitochondria = the powerhouse of the cell'],
    ['a Tab', 'Mitochondria\tthe powerhouse of the cell'],
    ['a colon and a space', 'Mitochondria: the powerhouse of the cell'],
    ['a double colon', 'Mitochondria::the powerhouse of the cell'],
    ['a full-width colon', 'Mitochondria：the powerhouse of the cell'],
    ['a spaced en dash', 'Mitochondria – the powerhouse of the cell'],
    ['a spaced em dash', 'Mitochondria — the powerhouse of the cell'],
  ])('makes a card from a line split by %s', (_separator, line) => {
    expect(cardsFromTxt(line)).toEqual([
      { front: 'Mitochondria', back: 'the powerhouse of the cell' },
    ]);
  });

  it.each([
    ["' - '", 'Mitochondria - the powerhouse of the cell'],
    ["' = '", 'Mitochondria = the powerhouse of the cell'],
  ])('makes a card from a %s line even in a file of prose', (_s, line) => {
    expect(cardsFromTxt([...prose, line].join('\n'))).toEqual([
      { front: 'Mitochondria', back: 'the powerhouse of the cell' },
    ]);
  });

  it.each([
    ['a colon and a space', 'Mitochondria: the powerhouse of the cell'],
    ['a double colon', 'Mitochondria::the powerhouse of the cell'],
    ['a full-width colon', 'Mitochondria：the powerhouse of the cell'],
    ['a spaced en dash', 'Mitochondria – the powerhouse of the cell'],
    ['a spaced em dash', 'Mitochondria — the powerhouse of the cell'],
  ])('makes no card from a line split by %s in a file of prose', (_s, line) => {
    expect(cardsFromTxt([...prose, line].join('\n'))).toEqual([]);
  });

  it('drops a double-colon line whose term is over 80 characters', () => {
    const term = 'M'.repeat(81);
    expect(
      cardsFromTxt(
        [
          `${term}::the powerhouse of the cell`,
          'Ribosome::where proteins are made',
          'Nucleus::holds the DNA',
        ].join('\n')
      )
    ).toEqual([
      { front: 'Ribosome', back: 'where proteins are made' },
      { front: 'Nucleus', back: 'holds the DNA' },
    ]);
  });
});

describe('the text-file landing FAQ names every separator the parser accepts', () => {
  const acceptedAlone = acceptedSeparators.filter(
    ({ line }) => cardsFromTxt(line).length === 1
  );
  const refusedInProse = acceptedSeparators.filter(
    ({ line }) => cardsFromTxt([...prose, line].join('\n')).length === 0
  );

  it('finds separators the parser refuses in a file of prose', () => {
    expect(acceptedAlone).toEqual(acceptedSeparators);
    expect(refusedInProse.map(({ englishName }) => englishName)).toEqual([
      'a Tab',
      'a colon',
      '::',
      'a full-width colon',
      'en or em dash',
      'en or em dash',
    ]);
  });

  it.each(acceptedAlone)(
    'the format answer names $englishName',
    ({ englishName }) => {
      expect(txtFaqAnswer('en', FORMAT_FAQ)).toContain(englishName);
    }
  );

  it.each(refusedInProse)(
    'the paragraph answer says $englishName makes no card in prose',
    ({ englishName }) => {
      expect(txtFaqAnswer('en', PARAGRAPH_FAQ)).toContain(englishName);
    }
  );

  const symbols = (separators: AcceptedSeparator[]) =>
    separators.flatMap(({ symbolInEveryLanguage }) =>
      symbolInEveryLanguage == null ? [] : [symbolInEveryLanguage]
    );

  it.each(locales)(
    'the %s format and paragraph answers carry every separator symbol',
    (locale) => {
      expect(symbols(acceptedAlone).length).toBeGreaterThan(0);
      for (const symbol of symbols(acceptedAlone)) {
        expect(txtFaqAnswer(locale, FORMAT_FAQ)).toContain(symbol);
      }
      for (const symbol of symbols(refusedInProse)) {
        expect(txtFaqAnswer(locale, PARAGRAPH_FAQ)).toContain(symbol);
      }
    }
  );
});
