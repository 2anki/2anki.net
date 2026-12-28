import { describe, expect, it } from 'vitest';

const pages = import.meta.glob(
  [
    './content/reference/file-formats.md',
    './content/de/reference/file-formats.md',
  ],
  { query: '?raw', import: 'default', eager: true }
) as Record<string, string>;

const LOCALES = [
  {
    language: 'en',
    root: './content/',
    columnNames: 'Name the columns front and back, or question and answer',
    columnFallback: 'Otherwise the first column is the front',
    nestedList: 'the item is the front, the nested list is the back.',
    images: 'Images under a heading land on the back.',
    nestedListImages:
      'An image in an item with a nested list stays on the front with that item.',
    strikethrough: 'Strikethrough text on a card becomes an Anki tag.',
    pairedQuestions:
      'a paragraph or numbered item that ends in a question mark is the front',
    markerLines:
      'Lines that start with Question: and Answer: (or Q1: and A1:) pair too',
    leftAlone:
      'A document with cloze deletions or lettered options (A:, B:, C:) is left as it is.',
  },
  {
    language: 'de',
    root: './content/de/',
    columnNames: 'Nenne die Spalten front und back oder question und answer',
    columnFallback: 'Sonst ist die erste Spalte die Vorderseite',
    nestedList:
      'Der Eintrag ist die Vorderseite, die eingerückte Liste die Rückseite.',
    images: 'Bilder unter einer Überschrift landen auf der Rückseite.',
    nestedListImages:
      'Ein Bild in einem Eintrag mit eingerückter Liste bleibt mit dem Eintrag auf der Vorderseite.',
    strikethrough:
      'Durchgestrichener Text auf einer Karte wird zu einem Anki-Tag.',
    pairedQuestions:
      'Ein Absatz oder nummerierter Eintrag, der mit einem Fragezeichen endet, ist die Vorderseite',
    markerLines:
      'Zeilen, die mit Frage: und Antwort: (oder F1: und A1:) beginnen, werden ebenfalls gepaart',
    leftAlone:
      'Ein Dokument mit Cloze-Lücken oder Antwortoptionen mit Buchstaben (A:, B:, C:) bleibt, wie es ist.',
  },
];

function formatRow(root: string, label: string): string {
  const line = pages[`${root}reference/file-formats.md`]
    ?.split('\n')
    .find((text) => text.startsWith(`| **${label}**`));
  expect(line).toBeDefined();
  return line ?? '';
}

describe('file formats page keeps the rules the upload page no longer lists', () => {
  it.each(LOCALES)(
    '$language CSV row says how column names map to front and back',
    ({ root, columnNames, columnFallback }) => {
      const row = formatRow(root, 'CSV');

      expect(row).toContain(columnNames);
      expect(row).toContain(columnFallback);
    }
  );

  it.each(LOCALES)(
    '$language Word row says an item with a nested list is the front',
    ({ root, nestedList }) => {
      expect(formatRow(root, 'Word')).toContain(nestedList);
    }
  );

  it.each(LOCALES)(
    '$language Word row says where images and strikethrough go',
    ({ root, images, nestedListImages, strikethrough }) => {
      const row = formatRow(root, 'Word');

      expect(row).toContain(images);
      expect(row).toContain(nestedListImages);
      expect(row).toContain(strikethrough);
    }
  );

  it.each(LOCALES)(
    '$language Word row lists the question and answer layouts without headings',
    ({ root, pairedQuestions, markerLines, leftAlone }) => {
      const row = formatRow(root, 'Word');

      expect(row).toContain(pairedQuestions);
      expect(row).toContain(markerLines);
      expect(row).toContain(leftAlone);
    }
  );
});
