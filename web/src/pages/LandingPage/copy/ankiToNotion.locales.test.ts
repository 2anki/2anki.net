import { describe, expect, it } from 'vitest';

import ankiToNotionCopy from './ankiToNotion';
import en from '../../../lib/i18n/locales/en/landing.json';
import de from '../../../lib/i18n/locales/de/landing.json';
import es from '../../../lib/i18n/locales/es/landing.json';
import fr from '../../../lib/i18n/locales/fr/landing.json';
import it_ from '../../../lib/i18n/locales/it/landing.json';
import ja from '../../../lib/i18n/locales/ja/landing.json';
import nl from '../../../lib/i18n/locales/nl/landing.json';
import pl from '../../../lib/i18n/locales/pl/landing.json';
import pt from '../../../lib/i18n/locales/pt/landing.json';
import ru from '../../../lib/i18n/locales/ru/landing.json';
import zh from '../../../lib/i18n/locales/zh/landing.json';

const english = en.pages['anki-to-notion'];

const noteUnit = {
  en: [en, 'notes'],
  de: [de, 'Notizen'],
  es: [es, 'notas'],
  fr: [fr, 'notes'],
  it: [it_, 'note'],
  ja: [ja, 'ノート'],
  nl: [nl, 'notities'],
  pl: [pl, 'notatek'],
  pt: [pt, 'notas'],
  ru: [ru, 'заметок'],
  zh: [zh, '条笔记'],
} as const;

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

  it('describes the import by note: one toggle per note, forward and reverse together', () => {
    expect(ankiToNotionCopy.subhead).toContain(
      'Each Anki note becomes a toggle'
    );
    expect(ankiToNotionCopy.whatComesAcross?.[0]?.body).toContain(
      'Forward and reverse cards from the same note share one toggle.'
    );
    expect(ankiToNotionCopy.description).toContain(
      'get each note as a Notion toggle'
    );
  });

  it('counts both import caps in notes on the English page', () => {
    const copy = [
      ankiToNotionCopy.description,
      ...ankiToNotionCopy.faqs.map((faq) => faq.a),
      en.hero.freeQuota,
    ].join(' ');
    expect(copy).toContain('1000 notes per import');
    expect(copy).not.toMatch(/cards per import/);
  });

  it.each(Object.entries(noteUnit))(
    'counts the free and Pro caps in notes in %s',
    (_lang, [landing, unit]) => {
      const faqs = landing.pages['anki-to-notion'].faqs;
      const freeCap = new RegExp(`1000 ?${unit}`);
      const proCap = new RegExp(`10 ?000 ?${unit}`);
      expect(landing.hero.freeQuota).toMatch(freeCap);
      expect(faqs['3'].a).toMatch(freeCap);
      expect(faqs['4'].a).toMatch(freeCap);
      expect(faqs['4'].a).toMatch(proCap);
    }
  );
});
