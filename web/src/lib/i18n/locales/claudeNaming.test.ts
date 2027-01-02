import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SUPPORTED_LANGUAGES } from '../supportedLanguages';

const CONNECTOR_KEYS_NAMING_CLAUDE = [
  'common:downloads.source.mcp',
  'common:pricing.connectorHeldIntro',
  'common:pricing.connectorHeldIntroClaimed',
  'common:pricing.connectorHeldIntroSignedOut',
  'common:pricing.connectorIntro',
  'common:pricing.connectorIntroClaimed',
  'common:pricing.connectorIntroSignedOut',
  'landing:answers.connector.claude',
  'semesterRenewal:confirmEmailEffects',
];

function stringValues(node: unknown, path: string[] = []): [string, string][] {
  if (typeof node === 'string') return [[path.join('.'), node]];
  if (node !== null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      stringValues(value, [...path, key])
    );
  }
  return [];
}

function keysNamingClaude(locale: string): string[] {
  const dir = join(__dirname, locale);
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .flatMap((file) => {
      const namespace = file.replace(/\.json$/, '');
      const data: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      return stringValues(data)
        .filter(([, value]) => value.includes('Claude'))
        .map(([key]) => `${namespace}:${key}`);
    })
    .sort();
}

function imageQuizDescription(locale: string): string {
  const cardOptions = JSON.parse(
    readFileSync(join(__dirname, locale, 'cardoptions.json'), 'utf8')
  ) as { options: Record<string, { description: string }> };
  return cardOptions.options['image-quiz-html-to-anki'].description;
}

describe.each(SUPPORTED_LANGUAGES)('Claude naming in %s', (locale) => {
  it('names Claude only in connector copy, and says AI where AI writes the cards', () => {
    expect(keysNamingClaude(locale)).toEqual(CONNECTOR_KEYS_NAMING_CLAUDE);
  });

  it("says the image quiz option sends the images to the chosen provider's API", () => {
    expect(imageQuizDescription(locale)).toMatch(
      /\{\{provider\}\}.*API|API.*\{\{provider\}\}/
    );
  });
});
