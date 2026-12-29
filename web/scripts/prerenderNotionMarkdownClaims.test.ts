import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emitAnswersPages,
  emitConvertHubPage,
  emitLandingPages,
} from './prerenderLandingPages';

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
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-notion-md-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

afterEach(() => {
  rmSync(buildDir, { recursive: true, force: true });
});

function landing(path: string): string {
  emitLandingPages(buildDir);
  return readFileSync(join(buildDir, path, 'index.html'), 'utf8');
}

function answer(slug: string): string {
  emitAnswersPages(buildDir);
  return readFileSync(join(buildDir, 'answers', slug, 'index.html'), 'utf8');
}

const NOTION_LINK_PASTING = [
  'Paste a link',
  'paste a page link',
  'paste a link',
  'Re-paste the link',
  'paste the page URL',
  'Paste a Notion page',
  'Paste the same page URL',
  'paste a URL',
  'paste the same page URL',
  'pasting a live page link',
];

const UNFETCHED_NOTE = 'replaced with a short note';

describe('prerendered Markdown and Notion claims', () => {
  it('names the deck after the first line on markdown-to-anki', () => {
    const html = landing('markdown-to-anki');
    expect(html).toContain('The first line of the file names the deck');
    expect(html).not.toContain('The first heading names the deck');
  });

  it('says on markdown-to-anki that one file uses one card style', () => {
    const html = landing('markdown-to-anki');
    expect(html).toContain('Use one style per file');
    expect(html).not.toContain('Mix and match with bullet-style cards');
  });

  it('says on markdown-to-anki that LaTeX stays plain text', () => {
    const html = landing('markdown-to-anki');
    expect(html).toContain('LaTeX is not converted');
    expect(html).not.toContain('MathJax');
    expect(html).not.toContain('the monospace styling is not');
  });

  it('states the free card cap on markdown-to-anki', () => {
    const html = landing('markdown-to-anki');
    expect(html).toContain('The free plan includes 100 cards a month');
    expect(html).not.toContain('under a minute for 1000 cards');
  });

  it('lists the Markdown card list on markdown-to-anki', () => {
    const html = landing('markdown-to-anki');
    expect(html).toContain('Images come across in a .zip');
    expect(html).not.toContain('Notion strikethrough becomes tags');
    expect(html).not.toContain('stray #, *, or $');
  });

  it.each([
    'notion-to-anki',
    'convert/notion-to-anki',
    'convert/notion-toggles-to-anki',
  ])('promises no link pasting on %s', (path) => {
    const html = landing(path);
    expect(html).toContain('get a .apkg');
    for (const claim of NOTION_LINK_PASTING) {
      expect(html).not.toContain(claim);
    }
  });

  it('answers the callout question on notion-to-anki', () => {
    const html = landing('notion-to-anki');
    expect(html).toContain('including toggles inside a callout');
    expect(html).toContain('A callout inside a toggle shows on the back');
  });

  it('scopes strikethrough tags on notion-to-anki', () => {
    const html = landing('notion-to-anki');
    expect(html).toContain('inside a toggle to tag just that card');
    expect(html).not.toContain(
      'Strikethrough text in the page body becomes a tag on every card'
    );
  });

  it('says on notion-to-anki that a missing image is left out', () => {
    const html = landing('notion-to-anki');
    expect(html).toContain('the card still comes through without it');
    expect(html).not.toContain(UNFETCHED_NOTE);
  });

  it('drops the upload-page connection step on notion-to-anki', () => {
    const html = landing('notion-to-anki');
    expect(html).toContain('No token to copy');
    expect(html).not.toContain('Connect Notion once on the upload page');
  });

  it('makes the same corrections on notion-zu-anki', () => {
    const html = landing('notion-zu-anki');
    expect(html).toContain('Mit Notion verbinden');
    expect(html).toContain('auch Toggles in einem Callout');
    expect(html).not.toContain('Füge den Link');
    expect(html).not.toContain('auf der Upload-Seite');
    expect(html).not.toContain('kurzen Hinweis');
  });

  it('names the Notion page as the source on convert/notion-toggles-to-anki', () => {
    const html = landing('convert/notion-toggles-to-anki');
    expect(html).toContain('Connect and pick the page');
    expect(html).not.toContain('Notion page link');
  });

  it('has Notion users pick the table page on convert/notion-tables-to-anki', () => {
    const html = landing('convert/notion-tables-to-anki');
    expect(html).toContain(
      'Drop your Notion export here, or connect Notion and pick the page with your table'
    );
    for (const claim of NOTION_LINK_PASTING) {
      expect(html).not.toContain(claim);
    }
  });

  it('says on convert/notion-export-to-anki that connecting skips the export', () => {
    const html = landing('convert/notion-export-to-anki');
    expect(html).toContain('find the page in 2anki');
    for (const claim of NOTION_LINK_PASTING) {
      expect(html).not.toContain(claim);
    }
  });

  it('promises no link pasting in the Notion entry on convert', () => {
    emitConvertHubPage(buildDir);
    const html = readFileSync(join(buildDir, 'convert', 'index.html'), 'utf8');
    expect(html).toContain('Connect Notion once, pick a page');
    expect(html).not.toContain('paste a page link');
  });

  it('says on convert/notion-to-anki that a missing image is left out', () => {
    const html = landing('convert/notion-to-anki');
    expect(html).toContain('the card still comes through without it');
    expect(html).not.toContain(UNFETCHED_NOTE);
  });

  it('scopes strikethrough tags and names the button on convert/notion-to-anki', () => {
    const html = landing('convert/notion-to-anki');
    expect(html).toContain('inside a toggle to tag just that card');
    expect(html).toContain('Connect to Notion');
    expect(html).not.toContain('go to the upload page');
  });

  it('names the deck after the first line on convert/markdown-to-anki', () => {
    const html = landing('convert/markdown-to-anki');
    expect(html).toContain('The first line of the file names the deck');
    expect(html).not.toContain('The first heading names the deck');
  });

  it('says on convert/markdown-to-anki that one file uses one card style', () => {
    const html = landing('convert/markdown-to-anki');
    expect(html).toContain('Use one style per file');
    expect(html).not.toContain('Mix Q/A and bullet-style cards');
  });

  it('says on convert/markdown-to-anki that LaTeX and embeds stay plain text', () => {
    const html = landing('convert/markdown-to-anki');
    expect(html).toContain('LaTeX is not converted');
    expect(html).toContain('come across as plain text, brackets included');
    expect(html).not.toContain('renders if MathJax is enabled');
    expect(html).not.toContain('ignored rather than erroring');
  });

  it('names the deck after the first line on answers/obsidian-to-anki', () => {
    const html = answer('obsidian-to-anki');
    expect(html).toContain('The first line of the note names the deck');
    expect(html).not.toContain('first heading');
    expect(html).not.toContain('lower headings name subdecks');
  });

  it('warns on answers/obsidian-to-anki that properties name a Q/A deck', () => {
    const html = answer('obsidian-to-anki');
    expect(html).toContain('takes its deck name from the --- line');
  });

  it('describes the Notion flow without pasting on answers/notion-to-anki-sync', () => {
    const html = answer('notion-to-anki-sync');
    expect(html).toContain('convert the page again in 2anki');
    for (const claim of NOTION_LINK_PASTING) {
      expect(html).not.toContain(claim);
    }
  });

  it('says on answers/obsidian-to-anki that one note uses one card style', () => {
    const html = answer('obsidian-to-anki');
    expect(html).toContain('Use one style per note');
    expect(html).not.toContain('You can mix Q/A cards and bullet-style cards');
  });

  it('says on answers/obsidian-to-anki that LaTeX and embeds stay plain text', () => {
    const html = answer('obsidian-to-anki');
    expect(html).toContain('LaTeX is not converted');
    expect(html).toContain('come across as plain text, brackets included');
    expect(html).toContain('come across as code inside the card');
    expect(html).not.toContain('MathJax');
    expect(html).not.toContain('is ignored rather than');
  });

  it('puts subdecks on subpages on answers/convert-notion-to-anki', () => {
    const html = answer('convert-notion-to-anki');
    expect(html).toContain(
      'Put toggles on subpages to split them into subdecks'
    );
    expect(html).not.toContain('Nest one level of toggles inside another');
    expect(html).not.toContain(
      'Strikethrough text anywhere on the page becomes a tag'
    );
  });

  it('describes the Notion flow without pasting on answers/convert-notion-to-anki', () => {
    const html = answer('convert-notion-to-anki');
    expect(html).toContain('Find the page in 2anki');
    expect(html).toContain('Convert the page again in 2anki');
    for (const claim of NOTION_LINK_PASTING) {
      expect(html).not.toContain(claim);
    }
    expect(html).not.toContain('go to the upload page');
  });

  it('says what comes across on answers/convert-notion-to-anki', () => {
    const html = answer('convert-notion-to-anki');
    expect(html).toContain('Notion equations come across as math');
    expect(html).not.toContain('render if MathJax is enabled');
    expect(html).not.toContain(UNFETCHED_NOTE);
  });
});
