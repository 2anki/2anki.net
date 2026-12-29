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
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-import-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

afterEach(() => {
  rmSync(buildDir, { recursive: true, force: true });
});

function prerendered(slug: string): string {
  emitLandingPages(buildDir);
  return readFileSync(join(buildDir, 'convert', slug, 'index.html'), 'utf8');
}

describe('prerendered import pages', () => {
  it.each([
    ['csv-to-anki', 'Cell text, no media'],
    ['language-reactor-to-anki', 'Images and audio stay out'],
  ])('lists on convert/%s what comes across', (slug, claim) => {
    const html = prerendered(slug);
    expect(html).toContain(claim);
    expect(html).not.toContain('Images render in the card');
  });
});
