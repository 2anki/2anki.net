import { describe, expect, it } from 'vitest';

import landing from './locales/en/landing.json';
import accountx from './locales/en/accountx.json';
import previews from './locales/en/previews.json';

import notionCopy from '../../pages/LandingPage/copy/notion';

describe('English landing and navigation copy', () => {
  it('writes the Notion landing title, h1 and description without an em-dash joiner', () => {
    for (const text of [
      notionCopy.title,
      notionCopy.h1,
      notionCopy.description,
    ]) {
      expect(text).not.toContain(' — ');
    }
  });

  it('writes the landing page h1s without an em-dash joiner', () => {
    const { pages, answers } = landing as unknown as {
      pages: Record<string, { h1?: string }>;
      answers: Record<string, { h1?: string }>;
    };
    const offenders = Object.entries({ ...pages, ...answers })
      .filter(([, page]) => page.h1?.includes(' — '))
      .map(([slug]) => slug);
    expect(offenders).toEqual([]);
  });

  it('splits the upsell line into sentences', () => {
    expect(landing.hero.upsellSeparator).toBe('. ');
    expect(landing.hero.getDayPass).toMatch(/^Get a Day Pass for /);
  });

  it('leaves the back-arrow glyph to the icon component', () => {
    const labels = [
      accountx.cardOptions.back,
      previews.page.backToNotionSearch,
      previews.page.backTo,
      previews.database.backToNotionSearch,
      previews.apkg.backToDownloads,
    ];
    for (const label of labels) expect(label).not.toContain('←');
  });
});
