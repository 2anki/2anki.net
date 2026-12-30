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
    'Het gratis abonnement bevat',
    'the free plan is called a subscription next to the paid subscription',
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
});
