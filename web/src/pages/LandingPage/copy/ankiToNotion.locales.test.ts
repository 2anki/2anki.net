import { describe, expect, it } from 'vitest';

import ankiToNotionCopy from './ankiToNotion';
import en from '../../../lib/i18n/locales/en/landing.json';

const english = en.pages['anki-to-notion'];

function indexed<T>(items: ReadonlyArray<T> | undefined): Record<string, T> {
  return Object.fromEntries((items ?? []).map((item, idx) => [`${idx}`, item]));
}

describe('deck-to-Notion copy and its English locale strings', () => {
  it('names the same section heading as the prerendered page', () => {
    expect(english.whatComesAcrossHeading).toBe(
      ankiToNotionCopy.whatComesAcrossHeading
    );
  });

  it('lists the same what-you-get items', () => {
    expect(english.whatComesAcross).toEqual(
      indexed(ankiToNotionCopy.whatComesAcross)
    );
  });

  it('asks and answers the same questions', () => {
    expect(english.faqs).toEqual(indexed(ankiToNotionCopy.faqs));
  });

  it('labels the same related links', () => {
    expect(english.relatedLinks).toEqual(
      indexed(ankiToNotionCopy.relatedLinks?.map((link) => link.label))
    );
  });

  it('lists the same steps and formats', () => {
    expect(english.steps).toEqual(indexed(ankiToNotionCopy.steps));
    expect(english.formats).toEqual(indexed(ankiToNotionCopy.formats));
  });

  it('describes cloze answers the way the import writes them, in bold', () => {
    const cloze = ankiToNotionCopy.whatComesAcross?.find(
      (item) => item.title === 'Cloze deletions'
    );
    expect(cloze?.body).toMatch(/bold/);
    expect(cloze?.body).not.toContain('{{');
  });

  it('does not promise to split a large deck across pages', () => {
    const answers = ankiToNotionCopy.faqs.map((faq) => faq.a).join(' ');
    expect(answers).not.toMatch(/split across multiple Notion pages/i);
  });
});
