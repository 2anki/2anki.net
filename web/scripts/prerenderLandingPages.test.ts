import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emitAnswersPages,
  emitConvertHubPage,
  emitLandingPages,
  emitMetaOnlyPages,
  emitNotionMarketplacePage,
  emitTokushohoPage,
  rewriteHead,
} from './prerenderLandingPages';
import { HUB_STYLE_TAG } from './prerenderShell';
import { TOKUSHOHO_ROWS } from '../src/pages/TokushohoPage/tokushohoContent';
import markdownCopy from '../src/pages/LandingPage/copy/markdown';
import { buildFaqJsonLd as buildLandingFaqJsonLd } from '../src/pages/LandingPage/landingJsonLd';
import {
  buildArticleJsonLd,
  buildFaqJsonLd as buildAnswersFaqJsonLd,
} from '../src/pages/AnswersPage/answersJsonLd';
import type { LandingCopy } from '../src/pages/LandingPage/types';
import notionCopy from '../src/pages/LandingPage/copy/notion';
import nursingCopy from '../src/pages/LandingPage/copy/nursing';
import japaneseCopy from '../src/pages/LandingPage/copy/japanese';
import medicalLectureSlidesCopy from '../src/pages/LandingPage/copy/medical-lecture-slides';
import notionZuAnkiCopy from '../src/pages/LandingPage/copy/notion-zu-anki';
import pdfZuAnkiCopy from '../src/pages/LandingPage/copy/pdf-zu-anki';
import powerpointZuAnkiCopy from '../src/pages/LandingPage/copy/powerpoint-zu-anki';
import { ANSWERS_PAGES } from '../src/pages/AnswersPage/answersConfig';
import { CONVERT_LANDING_PAGES } from '../src/pages/ConvertLandingPage/convertLandingConfig';
import { CONVERT_HUB_GROUPS } from '../src/pages/ConvertHubPage/convertHubGroups';
import { FALLBACK_PASS_PRICES } from '../src/pages/PricingPage/payment.links';
import {
  listConversionStarters,
  listEditorStarters,
} from '../../src/services/starters';

let buildDir: string;

const SOURCE_INDEX = `<!DOCTYPE html>
<html lang="en">
<head>
  <link rel="canonical" href="https://2anki.net" />
  <title>Create Anki Flashcards - 2anki.net</title>
  <meta name="description" content="Original description">
  <meta property="og:url" content="https://2anki.net:443">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="en_US">
  <meta property="og:title" content="2anki.net">
  <meta property="og:description" content="Original og description">
  <meta property="og:image" content="https://2anki.net/notion2anki.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="2anki.net">
  <meta name="twitter:description" content="Original twitter description">
  <meta name="twitter:image" content="https://2anki.net/notion2anki.png">
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

const countMatches = (html: string, needle: string | RegExp): number => {
  if (needle instanceof RegExp) {
    return (html.match(needle) ?? []).length;
  }
  return html.split(needle).length - 1;
};

beforeEach(() => {
  buildDir = mkdtempSync(join(tmpdir(), '2anki-prerender-'));
  mkdirSync(buildDir, { recursive: true });
  writeFileSync(join(buildDir, 'index.html'), SOURCE_INDEX, 'utf8');
});

describe('emitLandingPages', () => {
  it('writes one HTML file per landing path', () => {
    const files = emitLandingPages(buildDir);
    expect(files).toHaveLength(46);
    expect(
      files.some((p) => p.endsWith('convert/notion-toggles-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/notion-export-to-anki/index.html'))
    ).toBe(true);
    expect(files.some((p) => p.endsWith('notion-to-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('notion-zu-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('pdf-zu-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('powerpoint-zu-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('anki-for-japanese/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('quizlet-to-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('markdown-to-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('pdf-to-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('anki-to-notion/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('usmle-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('step1-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('nclex-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('mcat-anki/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('nursing-flashcards/index.html'))).toBe(
      true
    );
    expect(
      files.some((p) =>
        p.endsWith('anki-from-medical-lecture-slides/index.html')
      )
    ).toBe(true);
    expect(files.some((p) => p.endsWith('powerpoint-to-anki/index.html'))).toBe(
      true
    );
    expect(files.some((p) => p.endsWith('goodnotes-to-anki/index.html'))).toBe(
      true
    );
    expect(
      files.some((p) => p.endsWith('ai-flashcard-generator/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/notion-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/pdf-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/markdown-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/csv-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/html-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('convert/apkg-to-csv/index.html'))
    ).toBe(true);
  });

  it('replaces the title with the per-route title', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(`<title>${notionCopy.title}</title>`);
  });

  it('prerenders the fidelity-first title for the notion route', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<title>Notion to Anki: decks that open clean in Anki | 2anki</title>'
    );
  });

  it('prerenders the NCLEX page title', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'nclex-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<title>NCLEX Anki cards from your review notes | 2anki</title>'
    );
  });

  it.each([
    ['nursing-flashcards', nursingCopy],
    ['anki-for-japanese', japaneseCopy],
    ['anki-from-medical-lecture-slides', medicalLectureSlidesCopy],
  ])('prerenders the %s title from its copy file', (slug, copy) => {
    emitLandingPages(buildDir);
    const html = readFileSync(join(buildDir, slug, 'index.html'), 'utf8');
    expect(html).toContain(`<title>${copy.title}</title>`);
  });

  it('prerenders the proof section so crawlers without JS see it', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain('What you actually get in Anki');
  });

  it('names Notion, not Anki, as the destination on the deck-to-Notion page', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'anki-to-notion', 'index.html'),
      'utf8'
    );
    expect(html).toMatch(/<h2[^>]*>What you get in Notion<\/h2>/);
    expect(html).not.toContain('What you actually get in Anki');
  });

  it('prerenders every FAQ question and answer as visible body text', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    const body = html.slice(html.indexOf('<div id="root">'));
    for (const faq of notionCopy.faqs) {
      expect(body).toContain(
        faq.q
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
      );
    }
    expect(body).toContain('How it works');
    expect(body).toContain('Supported formats');
  });

  it('prerenders the text-file page FAQ as body text and FAQPage JSON-LD', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'convert', 'txt-to-anki', 'index.html'),
      'utf8'
    );
    const rootAt = html.indexOf('<div id="root">');
    const head = html.slice(0, rootAt);
    const body = html.slice(rootAt);
    const txtCopy = CONVERT_LANDING_PAGES.get('txt-to-anki');
    expect(body).toContain(
      `<p class="pre-subhead">${(txtCopy?.subhead ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')}</p>`
    );
    const faqs = txtCopy?.faqs ?? [];
    expect(faqs.map((faq) => faq.q)).toContain(
      'Can I write questions and answers instead?'
    );
    expect(
      faqs.find((faq) => faq.q === 'Can I write questions and answers instead?')
        ?.a
    ).toContain(
      'If your file already converts today, it converts the same way.'
    );
    for (const faq of faqs) {
      expect(body).toContain(
        faq.q
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
      );
      expect(head).toContain(`"name":${JSON.stringify(faq.q)}`);
      expect(head).toContain(`"text":${JSON.stringify(faq.a)}`);
    }
  });

  it('replaces the description with the per-route description', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      `<meta name="description" content="${notionCopy.description}">`
    );
  });

  it('points the canonical link at the route URL', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'pdf-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/pdf-to-anki/">'
    );
  });

  it('canonicalizes the /convert duplicates to the top-level slug', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'convert', 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/notion-to-anki/">'
    );
    expect(html).toContain(
      '<meta property="og:url" content="https://2anki.net/convert/notion-to-anki/">'
    );
  });

  it('injects FAQPage JSON-LD into the prerendered head', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain('application/ld+json');
    expect(html).toContain('"@type":"FAQPage"');
  });

  it('inserts the H1 into the root div so bots without JS can index it', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(notionCopy.h1);
    expect(html).toContain('id="upload"');
  });

  it('leaves the example card out of the prerendered hero for the app to draw', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'nursing-flashcards', 'index.html'),
      'utf8'
    );
    expect(html).toContain('id="upload"');
    expect(html).not.toContain('digoxin');
    expect(html).not.toContain('Which nerve supplies the deltoid?');
  });

  it('adds OpenGraph and Twitter meta tags to the head', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain('<meta property="og:title"');
    expect(html).toContain('<meta property="og:description"');
    expect(html).toContain('<meta name="twitter:title"');
  });

  it('does not duplicate og:* or twitter:* tags from the source index', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(countMatches(html, /<meta\s+property="og:title"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+property="og:description"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+property="og:url"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+property="og:type"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+name="twitter:title"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+name="twitter:description"/g)).toBe(1);
  });

  it('preserves og:image and twitter:card from the source index', () => {
    emitLandingPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain('<meta property="og:image"');
    expect(html).toContain('<meta name="twitter:card"');
  });
});

describe.each(['photo-to-anki', 'screenshot-to-anki'])(
  'the prerendered /convert/%s page',
  (slug) => {
    const prerenderedBody = (): string => {
      emitLandingPages(buildDir);
      const html = readFileSync(
        join(buildDir, 'convert', slug, 'index.html'),
        'utf8'
      );
      return html.slice(html.indexOf('<div id="root">'));
    };

    it('describes picking an image, not dropping a document', () => {
      const body = prerenderedBody();
      expect(body).toContain('Pick a photo or screenshot');
      expect(body).toContain(
        'One page per image, flat and evenly lit. JPEG, PNG, WebP, GIF, or HEIC, up to 10 MB.'
      );
      expect(body).toContain('AI drafts the cards');
      expect(body).not.toContain('Drop your file');
    });

    it('lists the image formats Photo to Deck accepts', () => {
      const body = prerenderedBody();
      const formats = Array.from(
        body
          .slice(body.indexOf('Supported formats'))
          .matchAll(/<li[^>]*>([^<]+)<\/li>/g),
        (match) => match[1]
      ).slice(0, 5);
      expect(formats).toEqual(['JPEG', 'PNG', 'WebP', 'GIF', 'HEIC']);
      expect(body).not.toContain('>Quizlet</li>');
    });

    it('puts no upload control in the crawlable hero', () => {
      const body = prerenderedBody();
      const hero = body.slice(0, body.indexOf('How it works'));
      expect(hero).not.toMatch(/<(a|button|input)\b/);
    });
  }
);

describe('emitLandingPages German hreflang twin', () => {
  const HREFLANG_EN =
    '<link rel="alternate" hreflang="en" href="https://2anki.net/notion-to-anki/">';
  const HREFLANG_DE =
    '<link rel="alternate" hreflang="de" href="https://2anki.net/notion-zu-anki/">';
  const HREFLANG_X_DEFAULT =
    '<link rel="alternate" hreflang="x-default" href="https://2anki.net/notion-to-anki/">';

  const readGerman = (): string => {
    emitLandingPages(buildDir);
    return readFileSync(join(buildDir, 'notion-zu-anki', 'index.html'), 'utf8');
  };

  const readEnglish = (): string => {
    emitLandingPages(buildDir);
    return readFileSync(join(buildDir, 'notion-to-anki', 'index.html'), 'utf8');
  };

  it('prerenders the authored German title', () => {
    expect(readGerman()).toContain(`<title>${notionZuAnkiCopy.title}</title>`);
    expect(readGerman()).toContain(
      '<title>Notion zu Anki: Karteikarten in Sekunden | 2anki</title>'
    );
  });

  it('sets the html lang attribute to de on the German page', () => {
    expect(readGerman()).toContain('<html lang="de">');
    expect(readGerman()).not.toContain('<html lang="en">');
  });

  it('self-canonicals the German page to itself, not the English page', () => {
    expect(readGerman()).toContain(
      '<link rel="canonical" href="https://2anki.net/notion-zu-anki/">'
    );
  });

  it('emits a single de_DE og:locale, replacing the base en_US one', () => {
    const html = readGerman();
    expect(html).toContain('<meta property="og:locale" content="de_DE">');
    expect(html).not.toContain('<meta property="og:locale" content="en_US">');
    expect(countMatches(html, /<meta\s+property="og:locale"/g)).toBe(1);
  });

  it('carries the full hreflang triplet on the German page', () => {
    const html = readGerman();
    expect(html).toContain(HREFLANG_EN);
    expect(html).toContain(HREFLANG_DE);
    expect(html).toContain(HREFLANG_X_DEFAULT);
  });

  it('carries the identical hreflang triplet on the English page', () => {
    const html = readEnglish();
    expect(html).toContain(HREFLANG_EN);
    expect(html).toContain(HREFLANG_DE);
    expect(html).toContain(HREFLANG_X_DEFAULT);
  });

  it('leaves the English page lang unchanged and out of German locale', () => {
    const html = readEnglish();
    expect(html).toContain('<html lang="en">');
    expect(html).not.toContain('<html lang="de">');
    expect(html).toContain('<meta property="og:locale" content="en_US">');
    expect(html).not.toContain('<meta property="og:locale" content="de_DE">');
  });

  it('marks the English section headings inside the German page as English', () => {
    const html = readGerman();
    const body = html.slice(html.indexOf('<div id="root">'));
    expect(body).toMatch(/<h2 lang="en"[^>]*>Common questions<\/h2>/);
    expect(body).not.toMatch(/<h2 style="[^"]*">Common questions<\/h2>/);
  });

  it('leaves the section headings of the English page unmarked', () => {
    const html = readEnglish();
    const body = html.slice(html.indexOf('<div id="root">'));
    expect(body).toMatch(/<h2 style="[^"]*">Common questions<\/h2>/);
  });

  it('renders the German med-exam framing in the crawlable body', () => {
    const html = readGerman();
    const body = html.slice(html.indexOf('<div id="root">'));
    expect(body).toContain('Für Medizin, Pflege und Examen gebaut');
    expect(body).toContain('Physikum');
  });
});

describe.each([
  {
    name: 'pdf',
    copy: pdfZuAnkiCopy,
    germanSlug: 'pdf-zu-anki',
    englishSlug: 'pdf-to-anki',
  },
  {
    name: 'powerpoint',
    copy: powerpointZuAnkiCopy,
    germanSlug: 'powerpoint-zu-anki',
    englishSlug: 'powerpoint-to-anki',
  },
])(
  'emitLandingPages German hreflang twin ($name)',
  ({ copy, germanSlug, englishSlug }) => {
    const hreflangEn = `<link rel="alternate" hreflang="en" href="https://2anki.net/${englishSlug}/">`;
    const hreflangDe = `<link rel="alternate" hreflang="de" href="https://2anki.net/${germanSlug}/">`;
    const hreflangXDefault = `<link rel="alternate" hreflang="x-default" href="https://2anki.net/${englishSlug}/">`;

    const readGerman = (): string => {
      emitLandingPages(buildDir);
      return readFileSync(join(buildDir, germanSlug, 'index.html'), 'utf8');
    };

    const readEnglish = (): string => {
      emitLandingPages(buildDir);
      return readFileSync(join(buildDir, englishSlug, 'index.html'), 'utf8');
    };

    it('prerenders the authored German title', () => {
      expect(readGerman()).toContain(`<title>${copy.title}</title>`);
    });

    it('sets the html lang attribute to de on the German page', () => {
      expect(readGerman()).toContain('<html lang="de">');
      expect(readGerman()).not.toContain('<html lang="en">');
    });

    it('self-canonicals the German page to itself, not the English page', () => {
      expect(readGerman()).toContain(
        `<link rel="canonical" href="https://2anki.net/${germanSlug}/">`
      );
    });

    it('emits a single de_DE og:locale, replacing the base en_US one', () => {
      const html = readGerman();
      expect(html).toContain('<meta property="og:locale" content="de_DE">');
      expect(html).not.toContain('<meta property="og:locale" content="en_US">');
      expect(countMatches(html, /<meta\s+property="og:locale"/g)).toBe(1);
    });

    it('carries the full hreflang triplet on the German page', () => {
      const html = readGerman();
      expect(html).toContain(hreflangEn);
      expect(html).toContain(hreflangDe);
      expect(html).toContain(hreflangXDefault);
    });

    it('carries the identical hreflang triplet on the English page', () => {
      const html = readEnglish();
      expect(html).toContain(hreflangEn);
      expect(html).toContain(hreflangDe);
      expect(html).toContain(hreflangXDefault);
    });

    it('leaves the English page lang unchanged and out of German locale', () => {
      const html = readEnglish();
      expect(html).toContain('<html lang="en">');
      expect(html).not.toContain('<html lang="de">');
      expect(html).toContain('<meta property="og:locale" content="en_US">');
      expect(html).not.toContain('<meta property="og:locale" content="de_DE">');
    });

    it('renders the German med-exam framing in the crawlable body', () => {
      const html = readGerman();
      const body = html.slice(html.indexOf('<div id="root">'));
      expect(body).toContain('Für Medizin, Pflege und Examen gebaut');
      expect(body).toContain('Physikum');
    });
  }
);

describe('emitMetaOnlyPages', () => {
  it.each([
    ['print', 'Print Anki flashcards — turn a deck into a PDF | 2anki'],
    ['templates', 'Anki note types: starter templates to import | 2anki'],
  ])(
    'gives /%s its own title and a self-referencing canonical',
    (slug, title) => {
      emitMetaOnlyPages(buildDir);
      const html = readFileSync(join(buildDir, slug, 'index.html'), 'utf8');
      expect(html).toContain(`<title>${title}</title>`);
      expect(html).toContain(
        `<link rel="canonical" href="https://2anki.net/${slug}/">`
      );
    }
  );

  it('writes one HTML file per meta-only route', () => {
    const files = emitMetaOnlyPages(buildDir);
    expect(files.some((p) => p.endsWith('upload/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('pricing/index.html'))).toBe(true);
    expect(files.some((p) => p.endsWith('about/index.html'))).toBe(true);
  });

  it('sets a unique title per route', () => {
    emitMetaOnlyPages(buildDir);
    const upload = readFileSync(join(buildDir, 'upload', 'index.html'), 'utf8');
    const pricing = readFileSync(
      join(buildDir, 'pricing', 'index.html'),
      'utf8'
    );
    const about = readFileSync(join(buildDir, 'about', 'index.html'), 'utf8');
    expect(upload).toContain(
      '<title>Upload notes and get an Anki deck — 2anki</title>'
    );
    expect(pricing).toContain(
      '<title>Pricing — Free, Pro, and one-time passes | 2anki</title>'
    );
    expect(about).toContain(
      '<title>About 2anki — open-source Notion to Anki converter</title>'
    );
  });

  it('points the canonical link at the route URL', () => {
    emitMetaOnlyPages(buildDir);
    const html = readFileSync(join(buildDir, 'pricing', 'index.html'), 'utf8');
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/pricing/">'
    );
  });

  it('emits the /app native-app social meta', () => {
    const files = emitMetaOnlyPages(buildDir);
    expect(files.some((p) => p.endsWith('app/index.html'))).toBe(true);
    const html = readFileSync(join(buildDir, 'app', 'index.html'), 'utf8');
    expect(html).toContain(
      '<title>Anki flashcards on iPhone — 2anki app</title>'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/app/">'
    );
    expect(html).toContain('<meta property="og:title"');
  });

  it('puts the App Store smart banner tag on /app and on no other page', () => {
    emitMetaOnlyPages(buildDir);
    const tag = '<meta name="apple-itunes-app" content="app-id=6775249373">';
    const app = readFileSync(join(buildDir, 'app', 'index.html'), 'utf8');
    expect(app).toContain(tag);
    for (const page of ['pricing', 'about', 'upload']) {
      const html = readFileSync(join(buildDir, page, 'index.html'), 'utf8');
      expect(html).not.toContain('apple-itunes-app');
    }
  });

  it('prerenders an h1 and intro so crawlers without JS see real content', () => {
    emitMetaOnlyPages(buildDir);
    const upload = readFileSync(join(buildDir, 'upload', 'index.html'), 'utf8');
    expect(upload).not.toContain('<div id="root"></div>');
    expect(upload).toContain('Turn your notes into Anki flashcards</h1>');
    const pricing = readFileSync(
      join(buildDir, 'pricing', 'index.html'),
      'utf8'
    );
    expect(pricing).toContain('<h1');
    expect(pricing).toContain('$7.99/mo or $64/yr');
  });

  it('says the app is free to download, not free outright', () => {
    emitMetaOnlyPages(buildDir);
    const app = readFileSync(join(buildDir, 'app', 'index.html'), 'utf8');

    expect(app).not.toContain('free on the App Store');
    expect(app).toContain(
      'Free to download on the App Store, with in-app purchases.'
    );
    expect(app).toContain(
      'Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights are parsed locally.'
    );
  });

  it('names only files the upload form takes, in the meta description and the intro', () => {
    emitMetaOnlyPages(buildDir);
    const upload = readFileSync(join(buildDir, 'upload', 'index.html'), 'utf8');

    expect(upload).not.toContain('.apkg');
    expect(upload).toContain(
      '<meta name="description" content="Drop a Notion export, PDF, Markdown, CSV, or HTML file. Get an Anki deck back.'
    );
    expect(upload).toContain(
      'Drop a Notion export, PDF, Markdown, CSV, or HTML file and 2anki builds a deck you open in Anki.'
    );
  });

  it('states the pass prices the pricing page shows, in the meta description and the intro', () => {
    emitMetaOnlyPages(buildDir);
    const pricing = readFileSync(
      join(buildDir, 'pricing', 'index.html'),
      'utf8'
    );
    const day = FALLBACK_PASS_PRICES['24h'];
    const week = FALLBACK_PASS_PRICES['7d'];
    const semester = FALLBACK_PASS_PRICES['120d'];

    expect(pricing).toContain(`One-time passes from ${day}.`);
    expect(pricing).toContain(
      `A Day Pass is ${day}, a Week Pass ${week}, a Semester Pass ${semester}`
    );
  });

  it('does not duplicate og:* tags from the source index', () => {
    emitMetaOnlyPages(buildDir);
    const html = readFileSync(join(buildDir, 'upload', 'index.html'), 'utf8');
    expect(countMatches(html, /<meta\s+property="og:title"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+property="og:url"/g)).toBe(1);
    expect(countMatches(html, /<meta\s+name="twitter:title"/g)).toBe(1);
  });

  it('prerenders every listed note type name and description on /templates', () => {
    emitMetaOnlyPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'templates', 'index.html'),
      'utf8'
    );
    const body = html.slice(html.indexOf('<div id="root">'));
    const seen = new Set<string>();
    const listed = [
      ...listConversionStarters(),
      ...listEditorStarters(),
    ].filter((starter) => {
      if (!starter.id || seen.has(starter.id)) return false;
      seen.add(starter.id);
      return true;
    });

    expect(listed.length).toBeGreaterThan(0);
    expect(html).toContain(
      '<title>Anki note types: starter templates to import | 2anki</title>'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/templates/">'
    );
    expect(body).toContain('Note types');
    const sectionHeadings = Array.from(
      body.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g),
      (match) => match[1]
    );
    expect(sectionHeadings).toEqual([
      'Community templates',
      'Official 2anki templates',
      'Starter note types',
    ]);
    for (const starter of listed) {
      expect(body).toContain(escapeForHtml(starter.name));
      expect(body).toContain(escapeForHtml(starter.description));
    }
  });
});

describe('emitTokushohoPage', () => {
  const read = () =>
    readFileSync(join(buildDir, 'tokushoho', 'index.html'), 'utf8');

  it('gives /tokushoho its own Japanese title and a self canonical', () => {
    emitTokushohoPage(buildDir);
    const html = read();
    expect(html).toContain('<title>特定商取引法に基づく表記 | 2anki</title>');
    expect(countMatches(html, /<link\s+rel="canonical"/g)).toBe(1);
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/tokushoho/">'
    );
  });

  it('declares the document Japanese', () => {
    emitTokushohoPage(buildDir);
    const html = read();
    expect(html).toContain('<html lang="ja">');
    expect(html).toContain('<meta property="og:locale" content="ja_JP">');
    expect(countMatches(html, /<meta\s+property="og:locale"/g)).toBe(1);
  });

  it.each(TOKUSHOHO_ROWS.map((row) => row.term))(
    'prerenders the %s field so a reader without JavaScript sees it',
    (term) => {
      emitTokushohoPage(buildDir);
      expect(read()).toContain(`<th scope="row">${term}</th>`);
    }
  );

  it('prerenders the support address as a mail link', () => {
    emitTokushohoPage(buildDir);
    expect(read()).toContain(
      '<a href="mailto:support@2anki.net">support@2anki.net</a>'
    );
  });
});

describe('emitNotionMarketplacePage', () => {
  it('writes a unique title and canonical', () => {
    emitNotionMarketplacePage(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-marketplace', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<title>Turn Notion pages into Anki flashcards | 2anki</title>'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/notion-marketplace/">'
    );
    expect(html).toContain('Your Notion notes become Anki cards');
  });

  it('promises no automatic sync to crawlers, in the head or the prerendered body', () => {
    emitNotionMarketplacePage(buildDir);
    const html = readFileSync(
      join(buildDir, 'notion-marketplace', 'index.html'),
      'utf8'
    );

    expect(html).toContain(
      '<meta name="description" content="Turn your Notion pages into Anki flashcards. Unlimited cards on a monthly plan, or pay once with a Day Pass. No exports, no zips.">'
    );
    expect(html).toContain('>Your Notion notes become Anki cards</h1>');
    expect(html).not.toMatch(/automatic|sync/i);
    expect(html).not.toContain('$7.99');
  });
});

describe('emitConvertHubPage', () => {
  const readHubRoot = (): string => {
    emitConvertHubPage(buildDir);
    const html = readFileSync(join(buildDir, 'convert', 'index.html'), 'utf8');
    return html.slice(html.indexOf('<div id="root">'));
  };

  it('serves every converter link the hub renders, so crawlers without JS can follow them', () => {
    const root = readHubRoot();
    const servedHrefs = Array.from(
      root.matchAll(/<a href="([^"]+)">/g),
      (match) => match[1]
    );
    const hubHrefs = CONVERT_HUB_GROUPS.flatMap((group) =>
      group.entries.map((entry) => entry.href)
    );

    expect(servedHrefs).toEqual(hubHrefs);
  });

  it('serves each group heading and each converter blurb as body text', () => {
    const root = readHubRoot();

    for (const group of CONVERT_HUB_GROUPS) {
      expect(root).toContain(`>${group.heading}</h2>`);
      for (const entry of group.entries) {
        expect(root).toContain(`>${entry.anchor}</a>`);
        expect(root).toContain(entry.blurb);
      }
    }
  });

  it('leaves out the single-upload steps the hub page never shows', () => {
    const root = readHubRoot();

    expect(root).not.toContain('How it works');
    expect(root).not.toContain('Supported formats');
  });
});

describe('emitAnswersPages', () => {
  it('prerenders the full article body — intro, every section, every FAQ', () => {
    emitAnswersPages(buildDir);
    const config = ANSWERS_PAGES.get('convert-notion-to-anki')!;
    const html = readFileSync(
      join(buildDir, 'answers', 'convert-notion-to-anki', 'index.html'),
      'utf8'
    );
    const body = html.slice(html.indexOf('<div id="root">'));
    expect(body).toContain('<article');
    for (const section of config.sections) {
      expect(body).toContain(
        section.heading
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
      );
    }
    for (const faq of config.faqs ?? []) {
      expect(body).toContain(
        faq.q
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
      );
    }
    expect(body).not.toContain('How it works');
  });

  it('writes one HTML file per answers slug', () => {
    const files = emitAnswersPages(buildDir);
    expect(files).toHaveLength(ANSWERS_PAGES.size);
    expect(
      files.some((p) => p.endsWith('answers/convert-notion-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('answers/notion-to-anki-sync/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('answers/pdf-to-anki/index.html'))
    ).toBe(true);
    expect(
      files.some((p) => p.endsWith('answers/quizlet-to-anki/index.html'))
    ).toBe(true);
  });

  it('sets the title for each answers page', () => {
    emitAnswersPages(buildDir);
    const config = ANSWERS_PAGES.get('convert-notion-to-anki')!;
    const html = readFileSync(
      join(buildDir, 'answers', 'convert-notion-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(`<title>${config.title}</title>`);
  });

  it('sets the canonical link to the answers path', () => {
    emitAnswersPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'answers', 'quizlet-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/answers/quizlet-to-anki/">'
    );
  });

  it('points the PDF answers page canonical at the PDF converter page', () => {
    emitAnswersPages(buildDir);
    const html = readFileSync(
      join(buildDir, 'answers', 'pdf-to-anki', 'index.html'),
      'utf8'
    );
    expect(countMatches(html, /<link\s+rel="canonical"/g)).toBe(1);
    expect(html).toContain(
      '<link rel="canonical" href="https://2anki.net/pdf-to-anki/">'
    );
    expect(html).toContain(
      '<meta property="og:url" content="https://2anki.net/answers/pdf-to-anki/">'
    );
  });

  it('injects the h1 into the root div', () => {
    emitAnswersPages(buildDir);
    const config = ANSWERS_PAGES.get('quizlet-to-anki')!;
    const html = readFileSync(
      join(buildDir, 'answers', 'quizlet-to-anki', 'index.html'),
      'utf8'
    );
    expect(html).toContain(config.h1);
  });
});

const STRUCTURED_DATA_SCRIPT =
  /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;

const SCRIPT_SAFE_ESCAPES = /\\u(003c|003e|0026|2028|2029)/g;

const unescapeScriptSafeJson = (raw: string): string =>
  raw.replace(SCRIPT_SAFE_ESCAPES, (_match, hex: string) =>
    String.fromCodePoint(Number.parseInt(hex, 16))
  );

describe.each([
  ['emitLandingPages', emitLandingPages],
  ['emitAnswersPages', emitAnswersPages],
])('%s structured data', (_name, emit) => {
  it('emits JSON-LD whose bytes differ from JSON.stringify only by escapes', () => {
    const files = emit(buildDir);
    const blocks = files.flatMap((file) =>
      Array.from(
        readFileSync(file, 'utf8').matchAll(STRUCTURED_DATA_SCRIPT),
        (match) => match[1]
      )
    );

    expect(blocks.length).toBeGreaterThanOrEqual(files.length);
    for (const raw of blocks) {
      const data: unknown = JSON.parse(raw);
      expect(unescapeScriptSafeJson(raw)).toBe(JSON.stringify(data));
      expect(JSON.parse(unescapeScriptSafeJson(raw))).toEqual(data);
      expect(raw).not.toMatch(/[<>&]/);
    }
  });
});

describe('a shell without a canonical', () => {
  beforeEach(() => {
    writeFileSync(
      join(buildDir, 'index.html'),
      SOURCE_INDEX.replace(
        '  <link rel="canonical" href="https://2anki.net" />\n',
        ''
      ),
      'utf8'
    );
  });

  it.each<[string, (dir: string) => unknown, string]>([
    ['a landing page', emitLandingPages, 'pdf-to-anki'],
    ['an answers page', emitAnswersPages, 'answers/quizlet-to-anki'],
    ['a meta-only page', emitMetaOnlyPages, 'pricing'],
    [
      'the Notion marketplace page',
      emitNotionMarketplacePage,
      'notion-marketplace',
    ],
  ])('gets one self canonical inserted on %s', (_label, emit, slug) => {
    emit(buildDir);
    const html = readFileSync(join(buildDir, slug, 'index.html'), 'utf8');
    expect(countMatches(html, /<link\s+rel="canonical"/g)).toBe(1);
    expect(html).toContain(
      `<link rel="canonical" href="https://2anki.net/${slug}/">`
    );
  });
});

const REPLACEMENT_PATTERNS =
  "Math $$x^2$$, match $&, group $1, before $` and after $'";

const escapeForHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const pageHtml = (pathname: string): string =>
  readFileSync(
    join(buildDir, pathname.replace(/^\//, ''), 'index.html'),
    'utf8'
  );

const rootOf = (html: string): string =>
  html.slice(html.indexOf('<div id="root">'));

describe('copy that looks like a replacement pattern', () => {
  it('keeps $$, $&, $1 and the context patterns literal in the prerendered head', () => {
    const copy: LandingCopy = {
      pathname: '/markdown-to-anki',
      title: REPLACEMENT_PATTERNS,
      description: REPLACEMENT_PATTERNS,
      h1: '',
      subhead: '',
      faqs: [],
    };
    const html = rewriteHead(SOURCE_INDEX, copy);
    const escaped = escapeForHtml(REPLACEMENT_PATTERNS);
    expect(html).toContain(`<title>${escaped}</title>`);
    expect(html).toContain(`<meta name="description" content="${escaped}">`);
    expect(html).toContain(`<meta property="og:title" content="${escaped}">`);
  });

  it.each([
    markdownCopy,
    CONVERT_LANDING_PAGES.get('markdown-to-anki')!,
    CONVERT_LANDING_PAGES.get('obsidian-to-anki')!,
  ])('prerenders the LaTeX example on $pathname as the copy has it', (copy) => {
    emitLandingPages(buildDir);
    const html = pageHtml(copy.pathname);
    const body = rootOf(html);
    for (const faq of copy.faqs) {
      expect(body).toContain(escapeForHtml(faq.a));
    }
    expect(html).toContain(
      `<script type="application/ld+json">${buildLandingFaqJsonLd(copy.faqs)}</script>`
    );
    expect(body).toMatch(/\$\$(\.\.\.|…)\$\$/);
  });

  it('prerenders the LaTeX example on the Obsidian answers page as the copy has it', () => {
    emitAnswersPages(buildDir);
    const config = ANSWERS_PAGES.get('obsidian-to-anki')!;
    const html = pageHtml('/answers/obsidian-to-anki');
    const body = rootOf(html);
    for (const section of config.sections) {
      expect(body).toContain(escapeForHtml(section.body));
    }
    for (const faq of config.faqs ?? []) {
      expect(body).toContain(escapeForHtml(faq.a));
    }
    expect(html).toContain(buildArticleJsonLd(config));
    expect(html).toContain(buildAnswersFaqJsonLd(config)!);
  });
});

describe('prerendered hero layout', () => {
  const heroOf = (slug: string) => {
    const html = readFileSync(join(buildDir, slug, 'index.html'), 'utf8');
    return html.slice(
      html.indexOf('<section id="upload"'),
      html.indexOf('</section>')
    );
  };

  beforeEach(() => {
    emitLandingPages(buildDir);
    emitConvertHubPage(buildDir);
  });

  it('holds the navigation bar height above the hero', () => {
    for (const slug of ['pdf-to-anki', 'convert']) {
      const html = readFileSync(join(buildDir, slug, 'index.html'), 'utf8');
      expect(html).toMatch(/<div class="pre-nav"[^>]*><\/div>.*<h1/s);
    }
  });

  it('reserves the upload zone and the AI choice on upload pages', () => {
    const hero = heroOf('pdf-to-anki');
    expect(hero).toContain('<div class="pre-ai"></div>');
    expect(hero).toContain('<div class="pre-upload"></div>');
    expect(hero).not.toContain('pre-gallery');
  });

  it('keeps room for the gallery note on the Notion page', () => {
    expect(heroOf('notion-to-anki')).toContain('<div class="pre-gallery">');
  });

  it('reserves a button instead of an upload zone on a link-out page', () => {
    const hero = heroOf('anki-to-notion');
    expect(hero).toContain('<div class="pre-cta"></div>');
    expect(hero).not.toContain('pre-upload');
  });

  it('leaves the upload zone out where the page shows its own tool', () => {
    const hero = heroOf('convert/apkg-to-csv');
    expect(hero).toContain('pre-hero pre-hero-tool');
    expect(hero).not.toContain('pre-upload');
    expect(hero).not.toContain('pre-ai');
  });

  it('keeps the placeholder styles inside the root React replaces', () => {
    const file = join(buildDir, 'pdf-to-anki', 'index.html');
    expect(readFileSync(file, 'utf8')).toMatch(
      /<div id="root"><style>.*\.pre-upload\{/s
    );
  });
});

describe('prerendered convert hub layout', () => {
  it('narrows the hero padding on phones like the mounted page', () => {
    expect(HUB_STYLE_TAG).toContain(
      '@media(max-width:639px){.pre-hub{padding:0 1rem}.pre-hub-hero{padding:2.5rem 0 2rem}}'
    );
  });
});

describe('prerendered pricing, answer and shared page layouts', () => {
  const read = (slug: string) =>
    readFileSync(join(buildDir, slug, 'index.html'), 'utf8');

  it.each([
    ['pricing', 'pre-pricing'],
    ['templates', 'pre-shared'],
    ['print', 'pre-shared'],
    ['security', 'pre-shared'],
    ['tokushoho', 'pre-shared'],
    ['answers/fsrs-explained', 'pre-answer'],
  ])('puts the %s heading where the mounted page has it', (slug, layout) => {
    emitMetaOnlyPages(buildDir);
    emitTokushohoPage(buildDir);
    emitAnswersPages(buildDir);

    expect(read(slug)).toMatch(
      new RegExp(
        `<div id="root"><style>.*</style><div class="pre-nav"></div><\\w+ class="${layout}"><h1 class="${layout}-title">`
      )
    );
  });
});
