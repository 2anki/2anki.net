import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LOCALES = [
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
] as const;

const SEPARATED_NUMBER =
  /(?<!\d)(?<!\d[.,\u00a0\u202f\u2009 ])(\d{1,3}(?:[.,\u00a0\u202f\u2009 ]\d{3})+)(?![\d]|[.,]\d)/g;
const RU_CARD_AS_MAP = /карт(а|ы|у|ой|е|ам|ами|ах)(?![а-яё])/i;
const RU_CARD_EXEMPTIONS = [
  '«Создавать карты с Claude AI»',
  'географические карты',
];
const RU_E_FOR_YO =
  /(?<![а-яё])(ее|еще|дает|берется|распознает(ся)?|зачеркнут[а-я]*|подойдет|обновленн[а-я]*)(?![а-яё])/i;

function stringValues(node: unknown, path: string[] = []): [string, string][] {
  if (typeof node === 'string') return [[path.join('.'), node]];
  if (node !== null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      stringValues(value, [...path, key])
    );
  }
  return [];
}

function landingValues(locale: string): [string, string][] {
  const raw = readFileSync(join(__dirname, locale, 'landing.json'), 'utf8');
  return stringValues(JSON.parse(raw));
}

function apkgCsvToolValues(locale: string): [string, string][] {
  const raw = readFileSync(join(__dirname, locale, 'tools.json'), 'utf8');
  return stringValues(JSON.parse(raw).apkgCsv);
}

function separatedNumbersBelowTenThousand(text: string): string[] {
  return [...text.matchAll(SEPARATED_NUMBER)]
    .map((match) => match[1])
    .filter((num) => Number(num.replace(/\D/g, '')) < 10000);
}

describe.each(LOCALES)('landing copy typography in %s', (locale) => {
  it('uses no em dash', () => {
    const offenders = landingValues(locale)
      .filter(([, value]) => value.includes('\u2014'))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('uses no em dash on the Anki to CSV tool', () => {
    const offenders = apkgCsvToolValues(locale)
      .filter(([, value]) => value.includes('\u2014'))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('writes numbers under 10 000 without a separator', () => {
    const offenders = landingValues(locale).flatMap(([key, value]) =>
      separatedNumbersBelowTenThousand(value).map((num) => `${key}: ${num}`)
    );
    expect(offenders).toEqual([]);
  });
});

describe('separated number detection', () => {
  it.each(['1 000', '1.000', '1,000', '5\u00a0000', '9\u202f999'])(
    'flags %s',
    (text) => {
      expect(separatedNumbersBelowTenThousand(`up to ${text} cards`)).toEqual([
        text,
      ]);
    }
  );

  it.each(['10 000', '10.000', '1000', '100 000', '1 000 000', '2.5'])(
    'leaves %s alone',
    (text) => {
      expect(separatedNumbersBelowTenThousand(`up to ${text} cards`)).toEqual(
        []
      );
    }
  );
});

describe('Russian card word detection', () => {
  it.each(['карты', 'карту', 'картами'])('flags %s', (word) => {
    expect(RU_CARD_AS_MAP.test(`создай ${word} из PDF`)).toBe(true);
  });

  it.each(['карточки', 'карточкам', 'картинки'])('leaves %s alone', (word) => {
    expect(RU_CARD_AS_MAP.test(`создай ${word} из PDF`)).toBe(false);
  });
});

describe('Russian ё detection', () => {
  it.each(['еще', 'Ее', 'дает', 'распознается', 'зачеркнутый', 'Подойдет'])(
    'flags %s',
    (word) => {
      expect(RU_E_FOR_YO.test(`это ${word} в Anki`)).toBe(true);
    }
  );

  it.each(['ещё', 'её', 'даёт', 'зачёркнутый', 'нее', 'распознаем'])(
    'leaves %s alone',
    (word) => {
      expect(RU_E_FOR_YO.test(`это ${word} в Anki`)).toBe(false);
    }
  );
});

describe('Russian landing copy', () => {
  it('calls a flashcard карточка, not карта', () => {
    const offenders = landingValues('ru')
      .filter(([, value]) => {
        const rest = RU_CARD_EXEMPTIONS.reduce(
          (text, exempt) => text.split(exempt).join(''),
          value
        );
        return RU_CARD_AS_MAP.test(rest);
      })
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('writes ё where these words need it', () => {
    const offenders = landingValues('ru')
      .filter(([, value]) => RU_E_FOR_YO.test(value))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
