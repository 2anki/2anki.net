import { describe, it, expect, beforeAll } from 'vitest';
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DOCS_CONTENT_DIR,
  emitDocsPages,
  SERVER_RENDERED_DOC_SLUGS,
} from './prerenderDocsPages';
import { sidebar } from '../src/pages/DocsPage/sidebar';

const SHELL = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Convert Notion to Anki Flashcards — 2anki.net</title>
  <meta name="description" content="Shell description">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

let buildDir: string;
let emitted: string[];

const page = (slug: string): string =>
  readFileSync(join(buildDir, 'documentation', slug, 'index.html'), 'utf8');

const docSlugs = sidebar
  .flatMap((group) => group.items)
  .filter((item) => item.href == null)
  .map((item) => item.slug)
  .filter((slug) => !SERVER_RENDERED_DOC_SLUGS.has(slug));

beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-docs-prerender-'));
  writeFileSync(join(buildDir, 'index.html'), SHELL, 'utf8');
  emitted = emitDocsPages(buildDir);
});

describe('emitDocsPages', () => {
  it('writes the docs home and one page per sidebar doc', () => {
    expect(emitted).toHaveLength(docSlugs.length + 1);
    expect(emitted).toContain(join(buildDir, 'documentation', 'index.html'));
    expect(emitted).toContain(
      join(buildDir, 'documentation', 'reference', 'glossary', 'index.html')
    );
  });

  it('leaves the legal pages to the server so they have one body source', () => {
    expect(emitted.some((file) => file.includes('reference/privacy'))).toBe(
      false
    );
    expect(emitted.some((file) => file.includes('reference/terms'))).toBe(
      false
    );
  });

  it('skips the external sidebar links and the German mirror', () => {
    expect(emitted.some((file) => file.includes('links/anki'))).toBe(false);
    expect(emitted.some((file) => file.includes('/de/'))).toBe(false);
  });

  it('gives a doc its own title, description and self canonical', () => {
    const html = page('start-here/connect-notion');
    expect(html).toContain(
      '<title>Connect Notion in 5 minutes | 2anki docs</title>'
    );
    expect(html).toContain(
      '<meta name="description" content="From signing in to your first deck downloaded.">'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/documentation/start-here/connect-notion/">'
    );
    expect(html.match(/<link\s+rel="canonical"/g)).toHaveLength(1);
  });

  it('renders the markdown body into the root so crawlers without JS read it', () => {
    const html = page('start-here/connect-notion');
    expect(html).not.toContain('<div id="root"></div>');
    expect(html).toContain(
      '<h1 class="pre-docs-title">Connect Notion in 5 minutes</h1>'
    );
    expect(html).toContain(
      '<h2 id="what-if-a-page-wont-show-up">What if a page won&#x27;t show up?</h2>'
    );
    expect(html).toContain(
      '<a href="/documentation/start-here/open-in-anki/">Open your deck in Anki</a>'
    );
  });

  it('prerenders the typed-answer rule as bold in the toggle title, not on the back', () => {
    expect(page('cards/card-types')).toContain(
      'bold text in the toggle&#x27;s title becomes the answer you type'
    );
    expect(page('cards/card-types')).toContain(
      'On a Notion connection the typed answer wins'
    );
    expect(page('cards/html')).toContain(
      '<code>&lt;summary&gt;</code> becomes the answer learners type'
    );
    expect(page('cards/html')).not.toContain(
      'on the back of a card becomes an input field'
    );
  });

  it('renders the PowerPoint row of the file formats table for crawlers', () => {
    const html = page('reference/file-formats');
    expect(html).toContain('not the slide number, date, footer, or header');
    expect(html).toContain('<strong>Embed images in cards</strong>');
  });

  it('links the image occlusion doc to its tool before the video, before the app loads', () => {
    const html = page('cards/image-occlusion');
    const start = html.indexOf(
      '<a href="/image-occlusion/">Open the image occlusion tool</a>'
    );
    expect(start).toBeGreaterThan(html.indexOf('<h1>Image occlusion</h1>'));
    expect(start).toBeLessThan(html.indexOf('<iframe'));
  });

  it.each(['cards/image-occlusion', 'start-here/upload-a-file'])(
    'paints the %s video as a poster that loads the player on click, before the app loads',
    (slug) => {
      const iframe = /<iframe[^>]*>/.exec(page(slug))?.[0] ?? '';
      expect(iframe).toMatch(/\ssrcdoc="/i);
      expect(iframe).toContain('/docs-assets/');
      expect(iframe).not.toMatch(/\ssrc="/);
    }
  );

  it.each(docSlugs.filter((slug) => slug !== 'cards/image-occlusion'))(
    'adds no start link to %s',
    (slug) => {
      expect(page(slug)).not.toContain('Open the image occlusion tool');
    }
  );

  it('drops callout fences instead of printing them as text', () => {
    const html = page('start-here/upload-a-file');
    expect(html).not.toContain(':::');
  });

  it('gives the docs home its title, a self canonical and links to every doc', () => {
    const html = readFileSync(
      join(buildDir, 'documentation', 'index.html'),
      'utf8'
    );
    expect(html).toContain('<title>Documentation | 2anki docs</title>');
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/documentation/">'
    );
    for (const slug of docSlugs) {
      expect(html).toContain(`href="/documentation/${slug}/"`);
    }
  });

  it.each(docSlugs)(
    '%s has its own docs title, not the generic one',
    (slug) => {
      const title = /<title>([^<]*)<\/title>/.exec(page(slug))?.[1];
      expect(title).toMatch(/ \| 2anki docs$/);
      expect(title).not.toBe('Documentation | 2anki docs');
    }
  );
});

describe('emitDocsPages with copy that looks like a replacement pattern', () => {
  it('keeps $$, $&, $1 and the context patterns literal in the prerendered body', () => {
    const contentDir = mkdtempSync(join(tmpdir(), '2anki-docs-content-'));
    cpSync(DOCS_CONTENT_DIR, contentDir, { recursive: true });
    appendFileSync(
      join(contentDir, 'reference', 'glossary.md'),
      "\nMath $$x^2$$, match $&, group $1, before $` and after $'.\n"
    );
    const outDir = mkdtempSync(join(tmpdir(), '2anki-docs-prerender-'));
    writeFileSync(join(outDir, 'index.html'), SHELL, 'utf8');

    emitDocsPages(outDir, contentDir);

    const html = readFileSync(
      join(outDir, 'documentation', 'reference', 'glossary', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      'Math $$x^2$$, match $&amp;, group $1, before $` and after $&#x27;.'
    );
  });
});

describe('prerendered docs layout', () => {
  it.each(['start-here/upload-a-file', ''])(
    'holds the navigation, search and sidebar space around "%s"',
    (slug) => {
      const html = readFileSync(
        join(buildDir, 'documentation', slug, 'index.html'),
        'utf8'
      );
      expect(html).toContain('<div class="pre-nav"></div>');
      expect(html).toContain('<div class="pre-docs-search"></div>');
      expect(html).toContain('<div class="pre-docs-side"></div>');
      expect(html).toContain('<main class="docs-prerender">');
    }
  );

  it('gives the doc title and the home title their real sizes', () => {
    expect(page('start-here/upload-a-file')).toContain(
      '<h1 class="pre-docs-title">'
    );
    expect(
      readFileSync(join(buildDir, 'documentation', 'index.html'), 'utf8')
    ).toContain('<h1 class="pre-docs-home-title">');
  });
});
