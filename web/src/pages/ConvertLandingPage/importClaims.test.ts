import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ANSWERS_PAGES } from '../AnswersPage/answersConfig';
import { CONVERT_HUB_GROUPS } from '../ConvertHubPage/convertHubGroups';
import { ankiFidelityProof } from '../LandingPage/copy/ankiFidelityProof';
import { CONVERT_LANDING_PAGES } from './convertLandingConfig';

const TABULAR_IMPORT_SLUGS = [
  'csv-to-anki',
  'brainscape-to-anki',
  'lingvist-to-anki',
  'studystack-to-anki',
  'zorbi-to-anki',
  'excel-to-anki',
  'google-sheets-to-anki',
  'pleco-to-anki',
  'language-reactor-to-anki',
];

const MEDIA_COMES_ACROSS =
  /(images?|audio|screenshots?|thumbnails?)\b[^.]*\b(come across|comes across|embedded|stays? (paired|attached)|plays the original)/i;

function strings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(strings);
  if (node != null && typeof node === 'object') {
    return Object.values(node).flatMap(strings);
  }
  return [];
}

function englishLanguageReactorPage(): unknown {
  const landing = JSON.parse(
    readFileSync(
      join(__dirname, '../../lib/i18n/locales/en/landing.json'),
      'utf8'
    )
  ) as { pages: Record<string, unknown> };
  return landing.pages['convert-language-reactor-to-anki'];
}

describe('import claims on landing pages', () => {
  it.each(TABULAR_IMPORT_SLUGS)(
    '%s promises nothing from the Notion card list',
    (slug) => {
      const across = CONVERT_LANDING_PAGES.get(slug)?.whatComesAcross ?? [];
      expect(across.length).toBeGreaterThan(0);
      const promised = across.filter((item) =>
        ankiFidelityProof.some((shared) => shared.title === item.title)
      );
      expect(promised).toEqual([]);
    }
  );

  it('scopes the shared tag promise to Notion strikethrough', () => {
    const tagItem = ankiFidelityProof.find((item) => /tag/i.test(item.title));
    expect(tagItem?.title).toMatch(/Notion/);
  });

  it('never says Language Reactor images or audio come across', () => {
    const languageReactor = CONVERT_LANDING_PAGES.get(
      'language-reactor-to-anki'
    );
    const hubBlurb = CONVERT_HUB_GROUPS.flatMap((group) => group.entries).find(
      (entry) => entry.slug === 'language-reactor-to-anki'
    );
    const languageAppAnswer = ANSWERS_PAGES.get('language-app-to-anki');
    const claims = strings([
      languageReactor,
      hubBlurb,
      languageAppAnswer,
    ]).filter(
      (text) => !text.trim().endsWith('?') && MEDIA_COMES_ACROSS.test(text)
    );
    expect(claims).toEqual([]);
  });

  it('has the English Language Reactor page say the media stays out', () => {
    const page = strings(englishLanguageReactorPage()).join('\n');
    expect(page).toMatch(/image and audio files in the ZIP are not added/);
  });
});
