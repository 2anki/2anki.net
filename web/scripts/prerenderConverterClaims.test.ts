import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitLandingPages } from './prerenderLandingPages';

const SOURCE_INDEX = `<!DOCTYPE html>
<html lang="en">
<head>
  <link rel="canonical" href="https://2anki.net" />
  <title>Create Anki Flashcards - 2anki.net</title>
  <meta name="description" content="Original description">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let buildDir: string;

beforeEach(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-claims-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

afterEach(() => {
  rmSync(buildDir, { recursive: true, force: true });
});

function prerendered(slug: string): string {
  emitLandingPages(buildDir);
  return readFileSync(join(buildDir, 'convert', slug, 'index.html'), 'utf8');
}

describe('prerendered converter claims', () => {
  it('says on convert/kindle-to-anki that each book gets its own subdeck', () => {
    const html = prerendered('kindle-to-anki');
    expect(html).toContain('with a subdeck for each book');
    expect(html).not.toContain('Split it into subdecks inside Anki');
  });

  it('says on convert/word-to-anki that the conversion runs on 2anki, not in the browser', () => {
    const html = prerendered('word-to-anki');
    expect(html).toContain('The conversion runs on 2anki, not in Anki.');
    expect(html).not.toContain('runs in your browser');
  });

  it('tells convert/google-slides-to-anki readers to download a .pptx, which keeps speaker notes', () => {
    const html = prerendered('google-slides-to-anki');
    expect(html).toContain('Microsoft PowerPoint (.pptx)');
    expect(html).toContain('any speaker notes are the back');
    expect(html).toContain('Download Google Slides as a .pptx');
    expect(html).not.toContain('Export Google Slides to PDF');
    expect(html).not.toContain('the following slide is the back');
    expect(html).not.toContain('edit before download');
    expect(html).not.toContain('import it through AnkiWeb');
  });

  it('says on convert/google-docs-to-anki that headings become card fronts', () => {
    const html = prerendered('google-docs-to-anki');
    expect(html).toContain('Headings become card fronts');
    expect(html).not.toContain('Headings name decks');
    expect(html).not.toContain('Markdown, which drops images');
  });

  it('names the free monthly card limit on convert/google-sheets-to-anki', () => {
    const html = prerendered('google-sheets-to-anki');
    expect(html).toContain('The free plan includes 100 cards a month');
    expect(html).not.toContain('gives you a 200-card deck');
  });
});
