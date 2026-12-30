import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/*.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

function collectStrings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node !== null && typeof node === 'object') {
    return Object.values(node).flatMap(collectStrings);
  }
  return [];
}

function stringsOf(language: string, namespace: string): string[] {
  const loaded = modules[`./locales/${language}/${namespace}.json`];
  expect(loaded).toBeDefined();
  return collectStrings(loaded.default);
}

const MISLEADING_PHRASES: [
  language: string,
  namespace: string,
  phrase: string,
  reading: string,
][] = [
  [
    'it',
    'landing',
    'Ogni elenco puntato di primo livello',
    'a whole bulleted list, not one bullet, becomes a card front',
  ],
  [
    'nl',
    'landing',
    'gratis abonnement',
    'the free plan is called a subscription next to the paid subscription',
  ],
  [
    'it',
    'downloadsx',
    'in un elenco puntato',
    'each question goes in a whole bulleted list, not one bullet',
  ],
  [
    'ru',
    'landing',
    'Изображения переносятся в .zip',
    'images are moved into a .zip',
  ],
  ['fr', 'landing', 'Les images passent dans un .zip', 'images go into a .zip'],
  [
    'pl',
    'landing',
    'Obrazy przechodzą w pliku .zip',
    'images pass inside a .zip',
  ],
  ['de', 'chat', 'Aktionen für die Unterhaltung', 'actions for entertainment'],
  [
    'de',
    'landing',
    '* oder - Zeichen',
    'an unhyphenated compound split across two symbols',
  ],
  [
    'nl',
    'landing',
    '* of - tekens',
    'an unhyphenated compound split across two symbols',
  ],
];

const CORRECTED_PHRASES: [
  language: string,
  namespace: string,
  phrase: string,
  expectedCount: number,
][] = [
  ['it', 'landing', 'Ogni punto elenco di primo livello', 3],
  ['it', 'downloadsx', 'in un punto elenco', 2],
  ['nl', 'landing', 'gratis plan', 5],
  ['ru', 'landing', 'Изображения переносятся через .zip', 3],
  ['fr', 'landing', 'Les images passent via un .zip', 3],
  ['pl', 'landing', 'Obrazy przenosisz w pliku .zip', 3],
  ['de', 'chat', 'Aktionen für diese Unterhaltung', 1],
  ['de', 'landing', 'Zeichen wie * oder -', 4],
  ['nl', 'landing', 'tekens zoals * of -', 4],
];

describe('translation review pass', () => {
  it.each(MISLEADING_PHRASES)(
    '%s %s no longer says "%s" (%s)',
    (language, namespace, phrase) => {
      const matches = stringsOf(language, namespace).filter((value) =>
        value.includes(phrase)
      );
      expect(matches).toEqual([]);
    }
  );

  it.each(CORRECTED_PHRASES)(
    '%s %s says "%s" %i times',
    (language, namespace, phrase, expectedCount) => {
      const matches = stringsOf(language, namespace).filter((value) =>
        value.includes(phrase)
      );
      expect(matches).toHaveLength(expectedCount);
    }
  );

  it('no nl locale file calls the free plan a subscription', () => {
    const offenders = Object.entries(modules)
      .filter(([path]) => path.startsWith('./locales/nl/'))
      .flatMap(([path, loaded]) =>
        collectStrings(loaded.default)
          .filter((value) => /gratis[- ]?abonnement/i.test(value))
          .map((value) => `${path}: ${value}`)
      );
    expect(offenders).toEqual([]);
  });

  it('nl plan card labels the free plan as a plan', () => {
    const chrome = stringsOf('nl', 'chrome');
    expect(chrome).toContain('Je plan');
    expect(chrome).not.toContain('Je abonnement');
  });
});
