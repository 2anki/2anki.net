import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitAnswersPages, emitLandingPages } from './prerenderLandingPages';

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
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-csv-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

afterEach(() => {
  rmSync(buildDir, { recursive: true, force: true });
});

function prerendered(slug: string): string {
  emitLandingPages(buildDir);
  return readFileSync(join(buildDir, 'convert', slug, 'index.html'), 'utf8');
}

describe('prerendered CSV column copy', () => {
  it.each(['csv-to-anki', 'brainscape-to-anki'])(
    'says on convert/%s that columns past the back are left off the card',
    (slug) => {
      const html = prerendered(slug);
      expect(html).toContain('left off the card');
      expect(html).not.toContain('joined into the back');
      expect(html).not.toContain('joins into the back');
      expect(html).not.toContain('Extra columns map to extra fields');
    }
  );

  it('names column B as the back in the CSV page hero', () => {
    expect(prerendered('csv-to-anki')).toContain(
      'Column A becomes the front, column B the back, and other columns are left out.'
    );
  });

  it('says on convert/csv-to-anki that only a named header row is skipped', () => {
    const html = prerendered('csv-to-anki');
    expect(html).toContain('A header row with those names is skipped.');
    expect(html).not.toContain(
      'A header row is detected and skipped automatically.'
    );
  });

  it('says on convert/google-sheets-to-anki that extra columns are left off the card', () => {
    const html = prerendered('google-sheets-to-anki');
    expect(html).toContain('Other columns are left off the card.');
    expect(html).not.toContain('kept as notes');
  });

  it('says on convert/excel-to-anki that only a named header row is skipped', () => {
    const html = prerendered('excel-to-anki');
    expect(html).toContain('2anki skips that row and maps the columns by name');
    expect(html).not.toContain('label the columns whatever you like');
  });

  it('says on answers/language-app-to-anki that extra columns are left off the card', () => {
    emitAnswersPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'answers', 'language-app-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain('other columns are left off the card');
    expect(html).not.toContain('everything after A');
  });
});
