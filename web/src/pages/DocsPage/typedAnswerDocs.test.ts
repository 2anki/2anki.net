import { describe, expect, it } from 'vitest';

import { loadDoc } from './loader';
import { searchDocs } from './search';
import { NON_ENGLISH_LANGUAGES } from '../../lib/i18n/supportedLanguages';

const LANGUAGES_WITHOUT_TRANSLATED_DOCS = NON_ENGLISH_LANGUAGES.filter(
  (language) => language !== 'de'
);

const ENGLISH = {
  'cards/card-types':
    "bold text in the toggle's title becomes the answer you type",
  'cards/html':
    '`<strong>` text in the `<summary>` becomes the answer learners type',
};

const GERMAN = {
  'cards/card-types':
    'Dann wird fetter Text im Titel des Toggles zur Antwort, die du tippst',
  'cards/html': '`<strong>`-Text im `<summary>` wird zu der Antwort',
};

const OLD_BACK_CLAIMS = [
  'bold text on the back becomes',
  'on the back of a card becomes an input field',
  'fetter Text auf der Rückseite zum Feld',
  'auf der Rückseite einer Karte wird zu einem Eingabefeld',
];

function body(slug: string, language?: string): string {
  const doc = loadDoc(slug, language);
  if (doc == null) {
    throw new Error(`no doc for ${slug}`);
  }
  return doc.body;
}

describe('the typed-answer docs every reader gets', () => {
  it.each(Object.entries(ENGLISH))(
    'tells English readers of %s that bold in the title makes the typed answer',
    (slug, claim) => {
      const text = body(slug);
      expect(text).toContain(claim);
      for (const old of OLD_BACK_CLAIMS) {
        expect(text).not.toContain(old);
      }
    }
  );

  it.each(Object.entries(GERMAN))(
    'tells German readers of %s the same',
    (slug, claim) => {
      const text = body(slug, 'de');
      expect(text).toContain(claim);
      for (const old of OLD_BACK_CLAIMS) {
        expect(text).not.toContain(old);
      }
    }
  );

  it.each(LANGUAGES_WITHOUT_TRANSLATED_DOCS)(
    'serves %s readers the corrected English pages',
    (language) => {
      for (const [slug, claim] of Object.entries(ENGLISH)) {
        expect(body(slug, language)).toContain(claim);
      }
    }
  );

  it.each([
    [
      'en',
      'On a Notion connection the typed answer wins',
      'with **Cloze Deletion** on, the cloze wins and the bold word stays visible',
    ],
    [
      'fr',
      'On a Notion connection the typed answer wins',
      'with **Cloze Deletion** on, the cloze wins and the bold word stays visible',
    ],
    [
      'de',
      'Bei einer Notion-Verbindung gewinnt die getippte Antwort',
      'mit **Cloze Deletion** an gewinnt Cloze, und das fette Wort bleibt sichtbar',
    ],
  ])(
    'tells %s readers which type wins on each path when a title has code and bold text',
    (language, notionClaim, uploadClaim) => {
      const text = body('cards/card-types', language);
      expect(text).toContain(notionClaim);
      expect(text).toContain(uploadClaim);
    }
  );

  it('finds the uploaded-file exception in docs search', () => {
    expect(
      searchDocs('exception uploaded files').map((result) => result.slug)
    ).toContain('cards/card-types');
  });
});
