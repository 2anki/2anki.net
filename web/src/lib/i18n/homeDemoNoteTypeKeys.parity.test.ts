import { describe, expect, it } from 'vitest';

const homepage = import.meta.glob('./locales/*/homepage.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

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

const PLURAL_FORMS: Record<string, string[]> = {
  en: ['one', 'other'],
  de: ['one', 'other'],
  es: ['one', 'other'],
  fr: ['one', 'other'],
  it: ['one', 'other'],
  nl: ['one', 'other'],
  pt: ['one', 'other'],
  ja: ['other'],
  pl: ['one', 'few', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  zh: ['other'],
};

const NOTE_TYPES = [
  'label',
  'basic',
  'reversed',
  'cloze',
  'overlappingCloze',
  'input',
  'mcq',
  'occlusion',
];

const HINTS = [
  'reversed',
  'cloze',
  'overlappingCloze',
  'input',
  'mcq',
  'occlusion',
];

const SAMPLES = [
  'reversedBack',
  'rootsDetail',
  'clozeSentence',
  'plexusTitle',
  'plexusRoots',
  'plexusTrunks',
  'plexusDivisions',
  'plexusCords',
  'plexusBranches',
  'inputPrompt',
  'inputAnswer',
  'inputField',
  'medianNerve',
  'ulnarNerve',
  'checked',
  'correct',
  'diagram',
  'occlusionPrompt',
  'humerusHead',
  'humerusNeck',
  'humerusShaft',
];

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function example(lang: string): Record<string, unknown> {
  return record(homepage[`./locales/${lang}/homepage.json`].default.example);
}

function nonEmptyString(value: unknown): string {
  expect(typeof value).toBe('string');
  expect(String(value).trim()).not.toBe('');
  return String(value);
}

describe('home demo note type i18n key parity', () => {
  it.each(LANGS)('%s names every note type tab', (lang) => {
    const types = record(example(lang).noteTypes);
    for (const key of NOTE_TYPES) nonEmptyString(types[key]);
  });

  it.each(LANGS)('%s carries a hint for every note type', (lang) => {
    const hints = record(example(lang).hints);
    for (const key of HINTS) nonEmptyString(hints[key]);
  });

  it.each(LANGS)('%s carries every sample string', (lang) => {
    const samples = record(example(lang).samples);
    for (const key of SAMPLES) nonEmptyString(samples[key]);
    nonEmptyString(example(lang).imageSource);
  });

  it.each(LANGS)('%s keeps both cloze tags in the cloze sentence', (lang) => {
    const sentence = nonEmptyString(
      record(example(lang).samples).clozeSentence
    );
    expect(sentence).toMatch(/<first>[^<]+<\/first>/);
    expect(sentence).toMatch(/<second>[^<]+<\/second>/);
  });

  it.each(LANGS)('%s keeps {{number}} in the occlusion prompt', (lang) => {
    expect(
      nonEmptyString(record(example(lang).samples).occlusionPrompt)
    ).toContain('{{number}}');
  });

  it.each(LANGS)('%s defines the box count plural forms', (lang) => {
    for (const suffix of PLURAL_FORMS[lang]) {
      expect(nonEmptyString(example(lang)[`boxCount_${suffix}`])).toContain(
        '{{count}}'
      );
    }
  });
});
