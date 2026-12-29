import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitLandingPages } from './prerenderLandingPages';

const SOURCE_INDEX = `<!DOCTYPE html>
<html lang="en">
<head>
  <link rel="canonical" href="https://2anki.net" />
  <title>Create Anki Flashcards - 2anki.net</title>
  <meta name="description" content="Original description">
  <meta property="og:url" content="https://2anki.net:443">
  <meta property="og:title" content="2anki.net">
  <meta property="og:description" content="Original og description">
  <meta name="twitter:title" content="2anki.net">
  <meta name="twitter:description" content="Original twitter description">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let buildDir: string;

beforeEach(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-a2n-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

describe('prerendered /anki-to-notion description', () => {
  it('writes the free import cap as 1000 notes, with no separator', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'anki-to-notion', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      'Free: up to 1000 notes per import, no add-on required.'
    );
    expect(html).not.toContain('1,000 notes per import');
    expect(html).not.toContain('cards per import');
  });
});
