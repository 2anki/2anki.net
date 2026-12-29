import { beforeEach, describe, expect, it } from 'vitest';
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
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let buildDir: string;

beforeEach(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-pptx-'));
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

function emittedBody(pathname: string): string {
  const file = emitLandingPages(buildDir).find((p) =>
    p.endsWith(`${pathname}/index.html`)
  );
  expect(file).toBeDefined();
  return readFileSync(file as string, 'utf8');
}

describe('prerendered /powerpoint-to-anki/', () => {
  it('names the .pptx in its first step', () => {
    const html = emittedBody('/powerpoint-to-anki');
    expect(html).toContain('Drop your .pptx');
    expect(html).toContain('Google Slides export');
  });

  it('lists PowerPoint first under Supported formats', () => {
    const html = emittedBody('/powerpoint-to-anki');
    const afterHeading = html.slice(html.indexOf('Supported formats'));
    const firstFormat = afterHeading.match(/<li[^>]*>([^<]*)<\/li>/)?.[1];
    expect(firstFormat).toMatch(/^PowerPoint/);
  });
});

describe('prerendered PowerPoint claims', () => {
  it('says on /powerpoint-to-anki/ that speaker notes go on the back', () => {
    const html = emittedBody('/powerpoint-to-anki');
    expect(html).toContain('Speaker notes go on the back of the slide');
    expect(html).not.toContain('are not picked up');
  });

  it('says on /powerpoint-to-anki/ that an image-only slide becomes a card beside text slides and is paired in an all-image deck', () => {
    const html = emittedBody('/powerpoint-to-anki');
    expect(html).toContain(
      'still becomes its own card, with that picture on the front'
    );
    expect(html).toContain('If every slide is an image, the slides are paired');
    expect(html).not.toContain('so they produce no card');
  });

  it('says on /powerpoint-zu-anki/ that speaker notes go on the back', () => {
    const html = emittedBody('/powerpoint-zu-anki');
    expect(html).toContain('Referentennotizen landen auf der Rückseite');
    expect(html).not.toContain('nicht erfasst');
  });

  it('says on /powerpoint-zu-anki/ that an image-only slide becomes a card beside text slides and is paired in an all-image deck', () => {
    const html = emittedBody('/powerpoint-zu-anki');
    expect(html).toContain(
      'zu einer eigenen Karte mit diesem Bild auf der Vorderseite'
    );
    expect(html).toContain('werden die Folien paarweise kombiniert');
    expect(html).not.toContain('erzeugen daher keine Karte');
    expect(html).not.toContain('Keine leeren Rückseiten');
  });
});
