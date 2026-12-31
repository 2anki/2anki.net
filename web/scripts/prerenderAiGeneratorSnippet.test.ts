import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitLandingPages } from './prerenderLandingPages';
import aiFlashcardGeneratorCopy from '../src/pages/LandingPage/copy/ai-flashcard-generator';

const SOURCE_INDEX = `<!DOCTYPE html>
<html lang="en">
<head>
  <link rel="canonical" href="https://2anki.net" />
  <title>Create Anki Flashcards - 2anki.net</title>
  <meta name="description" content="Original description">
  <meta property="og:title" content="2anki.net">
  <meta property="og:description" content="Original og description">
  <meta name="twitter:title" content="2anki.net">
  <meta name="twitter:description" content="Original twitter description">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let html: string;

beforeEach(() => {
  const buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-ai-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
  emitLandingPages(buildDir);
  html = readFileSync(
    join(buildDir, 'ai-flashcard-generator', 'index.html'),
    'utf8'
  );
});

describe('prerendered AI flashcard generator page', () => {
  it('carries the copy file title', () => {
    expect(html).toContain(`<title>${aiFlashcardGeneratorCopy.title}</title>`);
  });

  it('carries the copy file meta description', () => {
    expect(html).toContain(
      `<meta name="description" content="${aiFlashcardGeneratorCopy.description}">`
    );
  });

  it('carries the copy file H1', () => {
    expect(html).toContain(
      `<h1 class="pre-title">${aiFlashcardGeneratorCopy.h1}</h1>`
    );
  });
});
