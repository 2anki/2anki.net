import { describe, expect, it } from 'vitest';

const modules = import.meta.glob('./locales/*/*.json', {
  eager: true,
}) as Record<string, { default: Record<string, unknown> }>;

const LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

const SAMPLE_OPTION_NAMES: [namespace: string, key: string][] = [
  ['cardoptions', 'options.enable-input.label'],
  ['common', 'cardOptions.mcq.heading'],
  ['common', 'cardOptions.overlappingCloze.heading'],
];

function read(lang: string, namespace: string, key: string): string {
  const file = modules[`./locales/${lang}/${namespace}.json`]?.default;
  const value = key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      file
    );
  if (typeof value !== 'string') {
    throw new TypeError(`${lang}/${namespace}:${key} is missing`);
  }
  return value;
}

const cases = LANGS.flatMap((lang) =>
  SAMPLE_OPTION_NAMES.map(([namespace, key]) => ({
    lang,
    name: read(lang, namespace, key),
    note: read(lang, 'common', 'upload.form.sampleOptionsNote'),
  }))
);

describe('the sample ready-screen line names the Card options it turned on', () => {
  it.each(cases)(
    '$lang says "$name" as the Card options panel does',
    ({ name, note }) => {
      expect(note.toLocaleLowerCase()).toContain(name.toLocaleLowerCase());
    }
  );
});
