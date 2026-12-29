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

  it('sends Notion readers to the Notion section, not a link box', () => {
    const html = prerendered('notion-to-anki');
    expect(html).toContain('open the Notion section');
    expect(html).toContain('Pick a page, get a .apkg');
    expect(html).not.toContain('go to the upload page');
    expect(html).not.toContain('Paste a link');
  });

  it('says the first line of a Markdown file names the deck', () => {
    const html = prerendered('markdown-to-anki');
    expect(html).toContain('The first line of the file names the deck');
    expect(html).not.toContain('The first heading names the deck');
  });

  it('says Markdown math is not converted', () => {
    const html = prerendered('markdown-to-anki');
    expect(html).toContain('LaTeX is not converted');
    expect(html).not.toContain('renders if MathJax is enabled');
  });

  it('says Q and A lines are skipped in a file with bullet cards', () => {
    const html = prerendered('markdown-to-anki');
    expect(html).toContain('Use one style per file');
    expect(html).not.toContain('Mix Q/A and bullet-style cards');
  });

  it('says each Obsidian deck is named from the first line of the note', () => {
    const html = prerendered('obsidian-to-anki');
    expect(html).toContain('named from the note');
    expect(html).not.toContain('from its first heading');
  });

  it('says Obsidian wikilinks stay as plain text', () => {
    const html = prerendered('obsidian-to-anki');
    expect(html).toContain('come across as plain text, brackets included');
    expect(html).not.toContain('skipped rather than turned into a broken card');
  });

  it('offers image cards for handwritten OneNote pages and drops the AnkiWeb import', () => {
    const html = prerendered('onenote-to-anki');
    expect(html).toContain('can still become image cards');
    expect(html).not.toContain('sync it through AnkiWeb');
  });

  it('names the Evernote structures that become cards', () => {
    const html = prerendered('evernote-to-anki');
    expect(html).toContain('Nested lists and headings with text under them');
    expect(html).not.toContain('an attachments folder');
  });

  it.each(['markdown-to-anki', 'obsidian-to-anki'])(
    'does not promise %s readers that $ characters disappear',
    (slug) => {
      const html = prerendered(slug);
      expect(html).toContain('LaTeX is not converted');
      expect(html).not.toContain('stray #, *, or $');
    }
  );

  it.each(['markdown-to-anki', 'obsidian-to-anki', 'evernote-to-anki'])(
    'does not promise %s readers Notion strikethrough tags',
    (slug) => {
      const html = prerendered(slug);
      expect(html).toContain('Formatting, not symbols');
      expect(html).not.toContain('Notion strikethrough becomes tags');
    }
  );

  it('limits the OneNote formatting claim to Word exports', () => {
    const html = prerendered('onenote-to-anki');
    expect(html).toContain('Word keeps the formatting');
    expect(html).not.toContain('Formatting, not symbols');
    expect(html).not.toContain('Notion strikethrough becomes tags');
  });

  it.each(['markdown-to-anki', 'obsidian-to-anki'])(
    'tells %s readers images come across in a .zip',
    (slug) => {
      const html = prerendered(slug);
      expect(html).toContain('Images come across in a .zip');
    }
  );

  it('limits the OneNote heading claim to typed notes', () => {
    const html = prerendered('onenote-to-anki');
    expect(html).toContain('In typed notes, each heading becomes a card front');
    expect(html).not.toContain('Headings become card fronts, the body the back');
  });
});
