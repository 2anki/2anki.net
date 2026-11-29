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
    images: 'Images under a heading land on the back.',
    strikethrough: 'Strikethrough text on a card becomes an Anki tag.',
  },
  {
    language: 'de',
    root: './content/de/',
    columnNames: 'Nenne die Spalten front und back oder question und answer',
    columnFallback: 'Sonst ist die erste Spalte die Vorderseite',
    images: 'Bilder unter einer Überschrift landen auf der Rückseite.',
    strikethrough:
      'Durchgestrichener Text auf einer Karte wird zu einem Anki-Tag.',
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
    '$language Word row says where images and strikethrough go',
    ({ root, images, strikethrough }) => {
      const row = formatRow(root, 'Word');

      expect(row).toContain(images);
      expect(row).toContain(strikethrough);
    }
  );
});
