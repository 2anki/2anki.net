import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = resolve(__dirname, '..');

const read = (path: string) =>
  readFileSync(join(WEB_ROOT, path), 'utf-8').replace(/\s+/g, ' ');

describe('what the docs and llms.txt say about the native app', () => {
  it.each([
    ['public/llms.txt', 'free to download on the App Store'],
    [
      'src/pages/DocsPage/content/start-here/what-is-2anki.md',
      'free to download on the App Store',
    ],
    [
      'src/pages/DocsPage/content/de/start-here/what-is-2anki.md',
      'im App Store kostenlos herunterzuladen',
    ],
  ])('%s says the app is free to download', (path, phrase) => {
    const source = read(path);
    expect(source).toContain(phrase);
    expect(source).not.toMatch(/free on the App Store|kostenlos im App Store/);
  });

  it.each([
    'public/llms.txt',
    'src/pages/DocsPage/content/start-here/what-is-2anki.md',
  ])('%s names only the formats the app converts on the device', (path) => {
    const source = read(path);
    expect(source).toContain(
      'Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights'
    );
    expect(source).not.toContain('Files are parsed on-device');
  });

  it('llms.txt lists every feature that asks for sign-in', () => {
    expect(read('public/llms.txt')).toContain(
      'AI chat, Photo to Deck, live Notion sync, Anki → Notion, your own templates, and sync across devices'
    );
  });
});
