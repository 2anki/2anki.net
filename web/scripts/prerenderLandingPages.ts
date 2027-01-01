import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import notionCopy from '../src/pages/LandingPage/copy/notion';
import notionZuAnkiCopy from '../src/pages/LandingPage/copy/notion-zu-anki';
import pdfZuAnkiCopy from '../src/pages/LandingPage/copy/pdf-zu-anki';
import powerpointZuAnkiCopy from '../src/pages/LandingPage/copy/powerpoint-zu-anki';
import quizletCopy from '../src/pages/LandingPage/copy/quizlet';
import markdownCopy from '../src/pages/LandingPage/copy/markdown';
import pdfCopy from '../src/pages/LandingPage/copy/pdf';
import ankiToNotionCopy from '../src/pages/LandingPage/copy/ankiToNotion';
import usmleCopy from '../src/pages/LandingPage/copy/usmle';
import step1Copy from '../src/pages/LandingPage/copy/step1';
import nclexCopy from '../src/pages/LandingPage/copy/nclex';
import mcatCopy from '../src/pages/LandingPage/copy/mcat';
import nursingCopy from '../src/pages/LandingPage/copy/nursing';
import japaneseCopy from '../src/pages/LandingPage/copy/japanese';
import medicalLectureSlidesCopy from '../src/pages/LandingPage/copy/medical-lecture-slides';
import powerpointCopy from '../src/pages/LandingPage/copy/powerpoint';
import goodnotesCopy from '../src/pages/LandingPage/copy/goodnotes';
import aiFlashcardGeneratorCopy from '../src/pages/LandingPage/copy/ai-flashcard-generator';
import { CONVERT_LANDING_PAGES } from '../src/pages/ConvertLandingPage/convertLandingConfig';
import { ANSWERS_PAGES } from '../src/pages/AnswersPage/answersConfig';
import { CONVERT_HUB_GROUPS } from '../src/pages/ConvertHubPage/convertHubGroups';
import {
  buildArticleJsonLd,
  buildFaqJsonLd,
} from '../src/pages/AnswersPage/answersJsonLd';
import { buildFaqJsonLd as buildLandingFaqJsonLd } from '../src/pages/LandingPage/landingJsonLd';
import type { LandingCopy } from '../src/pages/LandingPage/types';
import { canonicalUrl } from '../src/lib/seo/canonicalUrl';
import { FALLBACK_PASS_PRICES } from '../src/pages/PricingPage/payment.links';
import {
  TOKUSHOHO_DESCRIPTION,
  TOKUSHOHO_PATH,
  TOKUSHOHO_ROWS,
  TOKUSHOHO_TITLE,
  type TokushohoRow,
} from '../src/pages/TokushohoPage/tokushohoContent';
import {
  DEFAULT_LANDING_FORMATS,
  DEFAULT_LANDING_STEPS,
} from '../src/pages/LandingPage/landingDefaults';
import {
  ANSWER_STYLE_TAG,
  HERO_STYLE_TAG,
  HUB_STYLE_TAG,
  NAV_PLACEHOLDER,
  PRICING_STYLE_TAG,
  SHARED_PAGE_STYLE_TAG,
} from './prerenderShell';
import { TOOL_HERO_PATHNAMES } from '../src/pages/ConvertLandingPage/toolHeroPathnames';
import { isCommunityTemplate } from '../src/lib/isCommunityTemplate';
import {
  listConversionStarters,
  listEditorStarters,
  type Starter,
} from '../../src/services/starters';

const LANDING_COPIES: LandingCopy[] = [
  notionCopy,
  notionZuAnkiCopy,
  pdfZuAnkiCopy,
  powerpointZuAnkiCopy,
  quizletCopy,
  markdownCopy,
  pdfCopy,
  ankiToNotionCopy,
  usmleCopy,
  step1Copy,
  nclexCopy,
  mcatCopy,
  nursingCopy,
  japaneseCopy,
  medicalLectureSlidesCopy,
  powerpointCopy,
  goodnotesCopy,
  aiFlashcardGeneratorCopy,
  ...Array.from(CONVERT_LANDING_PAGES.values()),
];

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function heroActionPlaceholder(copy: LandingCopy): string {
  if (TOOL_HERO_PATHNAMES.has(copy.pathname)) return '';
  if (copy.ctaHref != null) return '<div class="pre-cta"></div>';
  return '<div class="pre-ai"></div><div class="pre-upload"></div>';
}

function buildHeroFragment(copy: LandingCopy): string {
  const tool = TOOL_HERO_PATHNAMES.has(copy.pathname) ? ' pre-hero-tool' : '';
  const gallery =
    copy.galleryBadge === true ? '<div class="pre-gallery"></div>' : '';
  return [
    HERO_STYLE_TAG,
    '<div class="pre-page">',
    NAV_PLACEHOLDER,
    `<section id="upload" class="pre-hero${tool}">`,
    '<div class="pre-grid"><div>',
    `<h1 class="pre-title">${escapeHtml(copy.h1)}</h1>`,
    `<p class="pre-subhead">${escapeHtml(copy.subhead)}</p>`,
    gallery,
    heroActionPlaceholder(copy),
    '</div></div>',
    '</section>',
    '</div>',
  ].join('');
}

function buildHubHeroFragment(h1: string, subhead: string): string {
  return [
    HUB_STYLE_TAG,
    NAV_PLACEHOLDER,
    '<div class="pre-hub"><header class="pre-hub-hero">',
    `<h1 class="pre-hub-title">${escapeHtml(h1)}</h1>`,
    `<p class="pre-hub-subhead">${escapeHtml(subhead)}</p>`,
    '</header></div>',
  ].join('');
}

const SECTION_STYLE = 'max-width:720px;margin:0 auto;padding:2rem 1.5rem 0;';
const SECTION_LABEL_STYLE =
  'font-size:var(--text-sm);font-weight:var(--font-semibold);text-transform:uppercase;letter-spacing:0.15em;color:var(--color-text-tertiary);margin:0 0 0.75rem;';
const BODY_TEXT_STYLE =
  'color:var(--color-text-secondary);line-height:var(--leading-relaxed);margin:0 0 1rem;';

function sectionFragment(
  heading: string,
  inner: string,
  headingLang?: string
): string {
  const langAttribute =
    headingLang == null ? '' : ` lang="${escapeHtml(headingLang)}"`;
  return [
    `<section style="${SECTION_STYLE}">`,
    `<h2${langAttribute} style="${SECTION_LABEL_STYLE}">${escapeHtml(heading)}</h2>`,
    inner,
    '</section>',
  ].join('');
}

function faqFragment(
  faqs: ReadonlyArray<{ q: string; a: string }>,
  headingLang?: string
): string {
  if (faqs.length === 0) return '';
  const items = faqs
    .map(
      (faq) =>
        `<details><summary style="font-weight:var(--font-semibold);cursor:pointer;">${escapeHtml(
          faq.q
        )}</summary><p style="${BODY_TEXT_STYLE}">${escapeHtml(faq.a)}</p></details>`
    )
    .join('');
  return sectionFragment('Common questions', items, headingLang);
}

function buildBodyFragment(copy: LandingCopy): string {
  const headingLang = copy.htmlLang == null ? undefined : 'en';
  const steps = (copy.steps ?? DEFAULT_LANDING_STEPS)
    .map(
      (step, idx) =>
        `<div><p style="font-weight:var(--font-semibold);margin:0;">${idx + 1}. ${escapeHtml(
          step.title
        )}</p><p style="${BODY_TEXT_STYLE}">${escapeHtml(step.body)}</p></div>`
    )
    .join('');

  const formats = (copy.formats ?? DEFAULT_LANDING_FORMATS)
    .map(
      (format) =>
        `<li style="display:inline-block;margin:0 0.75rem 0.5rem 0;">${escapeHtml(format)}</li>`
    )
    .join('');

  const whatComesAcross =
    copy.whatComesAcross == null || copy.whatComesAcross.length === 0
      ? ''
      : sectionFragment(
          copy.whatComesAcrossHeading ?? 'What you actually get in Anki',
          copy.whatComesAcross
            .map(
              (item) =>
                `<div><p style="font-weight:var(--font-semibold);margin:0;">${escapeHtml(
                  item.title
                )}</p><p style="${BODY_TEXT_STYLE}">${escapeHtml(item.body)}</p></div>`
            )
            .join(''),
          headingLang
        );

  const related =
    copy.relatedLinks == null || copy.relatedLinks.length === 0
      ? ''
      : sectionFragment(
          'Related',
          `<ul style="list-style:none;padding:0;margin:0;">${copy.relatedLinks
            .map(
              (link) =>
                `<li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`
            )
            .join('')}</ul>`,
          headingLang
        );

  return [
    buildHeroFragment(copy),
    sectionFragment('How it works', steps, headingLang),
    sectionFragment(
      'Supported formats',
      `<ul style="list-style:none;padding:0;margin:0;">${formats}</ul>`,
      headingLang
    ),
    whatComesAcross,
    faqFragment(copy.faqs, headingLang),
    related,
  ].join('');
}

const REPLACED_OG_PROPERTIES = [
  'og:title',
  'og:description',
  'og:url',
  'og:type',
];
const REPLACED_TWITTER_NAMES = ['twitter:title', 'twitter:description'];

function stripExistingMeta(html: string): string {
  let next = html;
  for (const property of REPLACED_OG_PROPERTIES) {
    const pattern = new RegExp(
      `\\s*<meta\\s+property="${property}"[^>]*>`,
      'g'
    );
    next = next.replace(pattern, '');
  }
  for (const name of REPLACED_TWITTER_NAMES) {
    const pattern = new RegExp(`\\s*<meta\\s+name="${name}"[^>]*>`, 'g');
    next = next.replace(pattern, '');
  }
  return next;
}

function localizedHeadTags(copy: LandingCopy): string {
  const tags: string[] = [];
  for (const alt of copy.alternates ?? []) {
    tags.push(
      `<link rel="alternate" hreflang="${escapeHtml(
        alt.hreflang
      )}" href="${escapeHtml(alt.href)}">`
    );
  }
  if (copy.htmlLang != null) {
    const ogLocale = `${copy.htmlLang}_${copy.htmlLang.toUpperCase()}`;
    tags.push(`<meta property="og:locale" content="${escapeHtml(ogLocale)}">`);
  }
  return tags.join('\n  ');
}

function rewriteHtmlLang(html: string, copy: LandingCopy): string {
  const lang = copy.htmlLang;
  if (lang == null) {
    return html;
  }
  return html.replace(
    /<html lang="en">/,
    () => `<html lang="${escapeHtml(lang)}">`
  );
}

const CANONICAL_LINK = /<link\s+rel="canonical"[^>]*>/;

// The shell carries no canonical: an app route that is not prerendered must
// not inherit the homepage's, so every prerendered page brings its own.
function setCanonical(html: string, href: string): string {
  const tag = `<link rel="canonical" href="${href}">`;
  if (CANONICAL_LINK.test(html)) {
    return html.replace(CANONICAL_LINK, () => tag);
  }
  return html.replace(/<\/head>/, () => `  ${tag}\n</head>`);
}

export function rewriteHead(html: string, copy: LandingCopy): string {
  const canonical = canonicalUrl(copy.canonicalPathname ?? copy.pathname);
  const pageUrl = canonicalUrl(copy.pathname);
  const titleTag = `<title>${escapeHtml(copy.title)}</title>`;
  const descriptionTag = `<meta name="description" content="${escapeHtml(
    copy.description
  )}">`;
  const ogTags = [
    `<meta property="og:title" content="${escapeHtml(copy.title)}">`,
    `<meta property="og:description" content="${escapeHtml(
      copy.description
    )}">`,
    `<meta property="og:url" content="${pageUrl}">`,
    '<meta property="og:type" content="website">',
    `<meta name="twitter:title" content="${escapeHtml(copy.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(
      copy.description
    )}">`,
  ].join('\n  ');

  let next = html.replace(/<title>[\s\S]*?<\/title>/, () => titleTag);
  next = next.replace(/<meta\s+name="description"[^>]*>/, () => descriptionTag);
  next = setCanonical(next, canonical);
  next = stripExistingMeta(next);
  if (copy.htmlLang != null) {
    next = next.replace(/\s*<meta\s+property="og:locale"[^>]*>/g, '');
  }
  const localized = localizedHeadTags(copy);
  const headInsert = localized === '' ? ogTags : `${ogTags}\n  ${localized}`;
  next = next.replace(/<\/head>/, () => `  ${headInsert}\n</head>`);
  next = rewriteHtmlLang(next, copy);
  return next;
}

function rewriteRoot(html: string, copy: LandingCopy): string {
  const body = buildBodyFragment(copy);
  return html.replace(
    /<div id="root"><\/div>/,
    () => `<div id="root">${body}</div>`
  );
}

const NOTION_MARKETPLACE_META = {
  pathname: '/notion-marketplace',
  title: 'Turn Notion pages into Anki flashcards | 2anki',
  description:
    'Turn your Notion pages into Anki flashcards. Unlimited cards on a monthly plan, or pay once with a Day Pass. No exports, no zips.',
  h1: 'Your Notion notes become Anki cards',
  subhead:
    'Connect your workspace in 5 minutes. No exports, no zips, no manual steps.',
};

function buildNotionMarketplaceFragment(): string {
  return [
    '<section style="padding:4rem 1.5rem 3rem;text-align:center;">',
    '<div style="max-width:720px;margin:0 auto;">',
    `<h1 style="font-family:var(--font-display);margin:0 0 1rem;font-size:2.5rem;font-weight:700;max-width:20ch;margin-left:auto;margin-right:auto;">${escapeHtml(NOTION_MARKETPLACE_META.h1)}</h1>`,
    `<p style="margin:0 0 2rem;color:var(--color-text-secondary);font-size:1.125rem;">${escapeHtml(NOTION_MARKETPLACE_META.subhead)}</p>`,
    '</div>',
    '</section>',
  ].join('');
}

export function emitNotionMarketplacePage(buildDir: string): string {
  const meta = NOTION_MARKETPLACE_META;
  const indexPath = join(buildDir, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const canonical = canonicalUrl(meta.pathname);
  const slug = meta.pathname.replace(/^\//, '');
  const outDir = join(buildDir, slug);
  const outPath = join(outDir, 'index.html');
  mkdirSync(dirname(outPath), { recursive: true });

  const titleTag = `<title>${escapeHtml(meta.title)}</title>`;
  const descriptionTag = `<meta name="description" content="${escapeHtml(meta.description)}">`;
  const ogTags = [
    `<meta property="og:title" content="${escapeHtml(meta.title)}">`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}">`,
    `<meta property="og:url" content="${canonical}">`,
    '<meta property="og:type" content="website">',
  ].join('\n  ');

  let html = source.replace(/<title>[\s\S]*?<\/title>/, () => titleTag);
  html = html.replace(/<meta\s+name="description"[^>]*>/, () => descriptionTag);
  html = setCanonical(html, canonical);
  html = stripExistingMeta(html);
  html = html.replace(/<\/head>/, () => `  ${ogTags}\n</head>`);
  html = html.replace(
    /<div id="root"><\/div>/,
    () => `<div id="root">${buildNotionMarketplaceFragment()}</div>`
  );

  writeFileSync(outPath, html, 'utf8');
  return outPath;
}

const CONVERT_HUB_META = {
  pathname: '/convert',
  title: 'Convert anything to Anki: every converter | 2anki',
  description:
    'Browse every 2anki converter in one place. Turn Notion, Markdown, PDF, CSV, Quizlet, Brainscape, Pleco, and more into Anki flashcard decks.',
  h1: 'Convert anything to Anki',
  subhead:
    'Pick your source. Every converter turns your notes, files, or flashcards into a clean .apkg deck you study in Anki.',
};

function buildConvertHubGroupsFragment(): string {
  return CONVERT_HUB_GROUPS.map((group) =>
    sectionFragment(
      group.heading,
      `<ul style="list-style:none;padding:0;margin:0;">${group.entries
        .map(
          (entry) =>
            `<li><a href="${escapeHtml(entry.href)}">${escapeHtml(
              entry.anchor
            )}</a><p style="${BODY_TEXT_STYLE}">${escapeHtml(entry.blurb)}</p></li>`
        )
        .join('')}</ul>`
    )
  ).join('');
}

export function emitConvertHubPage(buildDir: string): string {
  const meta = CONVERT_HUB_META;
  const indexPath = join(buildDir, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const copy: LandingCopy = {
    pathname: meta.pathname,
    title: meta.title,
    description: meta.description,
    h1: meta.h1,
    subhead: meta.subhead,
    faqs: [],
  };
  const slug = meta.pathname.replace(/^\//, '');
  const outDir = join(buildDir, slug);
  const outPath = join(outDir, 'index.html');
  mkdirSync(dirname(outPath), { recursive: true });
  const body =
    buildHubHeroFragment(meta.h1, meta.subhead) +
    buildConvertHubGroupsFragment();
  const html = rewriteHead(source, copy).replace(
    /<div id="root"><\/div>/,
    () => `<div id="root">${body}</div>`
  );
  writeFileSync(outPath, html, 'utf8');
  return outPath;
}

export function emitLandingPages(buildDir: string): string[] {
  const indexPath = join(buildDir, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const emitted: string[] = [];

  for (const copy of LANDING_COPIES) {
    const slug = copy.pathname.replace(/^\//, '');
    const outDir = join(buildDir, slug);
    const outPath = join(outDir, 'index.html');
    mkdirSync(dirname(outPath), { recursive: true });
    let html = rewriteRoot(rewriteHead(source, copy), copy);
    const faqJsonLd = buildLandingFaqJsonLd(copy.faqs);
    if (faqJsonLd != null) {
      html = html.replace(
        /<\/head>/,
        () =>
          `  <script type="application/ld+json">${faqJsonLd}</script>\n</head>`
      );
    }
    writeFileSync(outPath, html, 'utf8');
    emitted.push(outPath);
  }
  return emitted;
}

export interface MetaOnlyPageMeta {
  pathname: string;
  title: string;
  description: string;
  h1: string;
  intro: string;
  smartBannerAppId?: string;
  layout?: 'pricing' | 'shared';
}

const META_ONLY_PAGES: MetaOnlyPageMeta[] = [
  {
    pathname: '/upload',
    title: 'Upload notes and get an Anki deck — 2anki',
    description:
      'Drop a Notion export, PDF, Markdown, CSV, or HTML file. Get an Anki deck back. Free for the first 100 cards a month, no add-on required.',
    h1: 'Turn your notes into Anki flashcards',
    intro:
      'Drop a Notion export, PDF, Markdown, CSV, or HTML file and 2anki builds a deck you open in Anki. Free for the first 100 cards a month — no add-on, no software to install.',
  },
  {
    pathname: '/pricing',
    layout: 'pricing',
    title: 'Pricing — Free, Pro, and one-time passes | 2anki',
    description: `Compare 2anki plans. Free converts 100 cards a month. Pro at $7.99/mo or $64/yr. One-time passes from ${FALLBACK_PASS_PRICES['24h']}.`,
    h1: 'Pricing',
    intro: `Free converts 100 cards a month. Pro is $7.99/mo or $64/yr. A Day Pass is ${FALLBACK_PASS_PRICES['24h']}, a Week Pass ${FALLBACK_PASS_PRICES['7d']}, a Semester Pass ${FALLBACK_PASS_PRICES['120d']} — one-time payments, no subscription. Cancel any subscription in one click.`,
  },
  {
    pathname: '/about',
    title: 'About 2anki — open-source Notion to Anki converter',
    description:
      'Why 2anki exists, who builds it, and how the project stays free and open source. Independent, no venture funding, supported by lifetime and subscription users.',
    h1: 'About 2anki',
    intro:
      '2anki turns what you study into Anki flashcards. Independent since 2020, open source, no venture funding — built by Alexander Alemayhu and contributors, funded by the people who use it.',
  },
  {
    pathname: '/app',
    title: 'Anki flashcards on iPhone — 2anki app',
    description:
      'Convert your notes and files into Anki decks on iPhone, iPad, and Mac. Markdown, PDF, Notion, CSV, OPML, Kindle — parsed on your device. On the App Store for iPhone, iPad, and Mac.',
    h1: '2anki for iPhone, iPad, and Mac',
    intro:
      'Convert notes and files into Anki decks on your device. Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights are parsed locally. Free to download on the App Store, with in-app purchases.',
    smartBannerAppId: '6775249373',
  },
  {
    pathname: '/print',
    layout: 'shared',
    title: 'Print Anki flashcards — turn a deck into a PDF | 2anki',
    description:
      'Drop an Anki deck (.apkg) and get a PDF of its cards you can print or share. Study on paper, hand out to a study group, or keep an offline copy.',
    h1: 'Print your flashcards',
    intro:
      "Drop an Anki deck (.apkg) here. We'll make a PDF you can print or share.",
  },
  {
    pathname: '/templates',
    layout: 'shared',
    title: 'Anki note types: starter templates to import | 2anki',
    description:
      'Starter Anki note types you can drop in or customize: preview the front and back, then open the .apkg in Anki to import the template.',
    h1: 'Note types',
    intro:
      'Starter Anki note types you can drop in or customize. Open the .apkg in Anki to import.',
  },
  {
    pathname: '/security',
    layout: 'shared',
    title: 'Report a security vulnerability — 2anki',
    description:
      'How to report a security issue in 2anki: what to include, what is in scope, and how fast we respond. Covers 2anki.net, the API, and the open-source repository.',
    h1: 'Report a security vulnerability',
    intro:
      'Found a security issue in 2anki.net, the API, or the open-source repository? Email support@2anki.net with a clear write-up, steps to reproduce, and what you could access.',
  },
  {
    pathname: '/contact',
    title: 'Contact 2anki — support and feedback',
    description:
      'Reach the people who build 2anki. Report a conversion problem, ask a billing question, or send feedback — messages go straight to the maintainer.',
    h1: 'Contact 2anki',
    intro:
      'Report a conversion problem, ask a billing question, or send feedback. Messages go straight to the maintainer.',
  },
];

const FEATURED_NOTE_TYPE_IDS = [
  'community-anking-io',
  'community-prettify-dracula',
  'community-french-delights',
  'official-n2a-basic',
  'official-material-basic',
  'official-n2a-cloze',
];

function featuredNoteTypeRank(id: string): number {
  const index = FEATURED_NOTE_TYPE_IDS.indexOf(id);
  return index === -1 ? FEATURED_NOTE_TYPE_IDS.length : index;
}

function uniqueNoteTypes(items: Starter[], seen: Set<string>): Starter[] {
  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function listedGalleryNoteTypes(): {
  community: Starter[];
  official: Starter[];
  starters: Starter[];
} {
  const seen = new Set<string>();
  const published = uniqueNoteTypes(listConversionStarters(), seen);
  const editor = uniqueNoteTypes(listEditorStarters(), seen);
  const byFeatured = (left: Starter, right: Starter) =>
    featuredNoteTypeRank(left.id) - featuredNoteTypeRank(right.id);
  return {
    community: [...editor, ...published]
      .filter((item) => isCommunityTemplate(item))
      .sort(byFeatured),
    official: published
      .filter((item) => !isCommunityTemplate(item))
      .sort(byFeatured),
    starters: editor.filter((item) => !isCommunityTemplate(item)),
  };
}

function noteTypeListFragment(
  heading: string,
  items: ReadonlyArray<Starter>
): string {
  if (items.length === 0) return '';
  const rows = items
    .map(
      (item) =>
        `<li><p style="font-weight:var(--font-semibold);margin:0;">${escapeHtml(
          item.name
        )}</p><p style="${BODY_TEXT_STYLE}">${escapeHtml(
          item.description
        )}</p></li>`
    )
    .join('');
  return [
    `<h2 class="pre-shared-title" style="font-size:var(--text-xl);margin:1.5rem 0 0.75rem;">${escapeHtml(
      heading
    )}</h2>`,
    `<ul style="list-style:none;padding:0;margin:0;">${rows}</ul>`,
  ].join('');
}

function templatesCatalogFragment(): string {
  const { community, official, starters } = listedGalleryNoteTypes();
  return [
    noteTypeListFragment('Community templates', community),
    noteTypeListFragment('Official 2anki templates', official),
    noteTypeListFragment('Starter note types', starters),
  ].join('');
}

function metaOnlyFragment(meta: MetaOnlyPageMeta): string {
  const h1 = escapeHtml(meta.h1);
  const intro = escapeHtml(meta.intro);
  if (meta.layout === 'pricing') {
    return [
      PRICING_STYLE_TAG,
      NAV_PLACEHOLDER,
      '<section class="pre-pricing">',
      `<h1 class="pre-pricing-title">${h1}</h1>`,
      `<p style="${BODY_TEXT_STYLE}">${intro}</p>`,
      '</section>',
    ].join('');
  }
  if (meta.layout === 'shared') {
    const catalog =
      meta.pathname === '/templates' ? templatesCatalogFragment() : '';
    return [
      SHARED_PAGE_STYLE_TAG,
      NAV_PLACEHOLDER,
      '<section class="pre-shared">',
      `<h1 class="pre-shared-title">${h1}</h1>`,
      `<p class="pre-shared-intro">${intro}</p>`,
      catalog,
      '</section>',
    ].join('');
  }
  return [
    '<section style="max-width:720px;margin:0 auto;padding:3rem 1.5rem;">',
    `<h1 style="font-family:var(--font-display);font-size:clamp(2rem, 5vw, 2.75rem);line-height:1.15;margin:0 0 1rem;">${h1}</h1>`,
    `<p style="${BODY_TEXT_STYLE}">${intro}</p>`,
    '</section>',
  ].join('');
}

export function emitMetaOnlyPages(buildDir: string): string[] {
  const indexPath = join(buildDir, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const emitted: string[] = [];

  for (const meta of META_ONLY_PAGES) {
    const canonical = canonicalUrl(meta.pathname);
    const slug = meta.pathname.replace(/^\//, '');
    const outDir = join(buildDir, slug);
    const outPath = join(outDir, 'index.html');
    mkdirSync(dirname(outPath), { recursive: true });

    const titleTag = `<title>${escapeHtml(meta.title)}</title>`;
    const descriptionTag = `<meta name="description" content="${escapeHtml(meta.description)}">`;
    const ogTags = [
      `<meta property="og:title" content="${escapeHtml(meta.title)}">`,
      `<meta property="og:description" content="${escapeHtml(meta.description)}">`,
      `<meta property="og:url" content="${canonical}">`,
      '<meta property="og:type" content="website">',
      `<meta name="twitter:title" content="${escapeHtml(meta.title)}">`,
      `<meta name="twitter:description" content="${escapeHtml(meta.description)}">`,
      ...(meta.smartBannerAppId == null
        ? []
        : [
            `<meta name="apple-itunes-app" content="app-id=${escapeHtml(meta.smartBannerAppId)}">`,
          ]),
    ].join('\n  ');

    let html = source.replace(/<title>[\s\S]*?<\/title>/, () => titleTag);
    html = html.replace(
      /<meta\s+name="description"[^>]*>/,
      () => descriptionTag
    );
    html = setCanonical(html, canonical);
    html = stripExistingMeta(html);
    html = html.replace(/<\/head>/, () => `  ${ogTags}\n</head>`);
    html = html.replace(/<div id="root"><\/div>/, () =>
      ['<div id="root">', metaOnlyFragment(meta), '</div>'].join('')
    );

    writeFileSync(outPath, html, 'utf8');
    emitted.push(outPath);
  }
  return emitted;
}

function tokushohoRowFragment(row: TokushohoRow): string {
  const lines = row.details.map(
    (line) => `<p style="margin:0 0 0.5rem;">${escapeHtml(line)}</p>`
  );
  if (row.link != null) {
    lines.push(
      `<p style="margin:0 0 0.5rem;"><a href="${escapeHtml(row.link.href)}">${escapeHtml(row.link.label)}</a></p>`
    );
  }
  return `<tr><th scope="row">${escapeHtml(row.term)}</th><td>${lines.join('')}</td></tr>`;
}

export function emitTokushohoPage(buildDir: string): string {
  const source = readFileSync(join(buildDir, 'index.html'), 'utf8');
  const copy: LandingCopy = {
    pathname: TOKUSHOHO_PATH,
    title: `${TOKUSHOHO_TITLE} | 2anki`,
    description: TOKUSHOHO_DESCRIPTION,
    h1: TOKUSHOHO_TITLE,
    subhead: '',
    faqs: [],
  };
  const outPath = join(
    buildDir,
    TOKUSHOHO_PATH.replace(/^\//, ''),
    'index.html'
  );
  mkdirSync(dirname(outPath), { recursive: true });

  let html = rewriteHead(source, copy);
  html = html.replace(/\s*<meta\s+property="og:locale"[^>]*>/g, '');
  html = html.replace(
    /<\/head>/,
    '  <meta property="og:locale" content="ja_JP">\n</head>'
  );
  html = html.replace(/<html lang="en">/, '<html lang="ja">');
  html = html.replace(/<div id="root"><\/div>/, () =>
    [
      `<div id="root">${SHARED_PAGE_STYLE_TAG}${NAV_PLACEHOLDER}<section class="pre-shared">`,
      `<h1 class="pre-shared-title">${escapeHtml(TOKUSHOHO_TITLE)}</h1>`,
      `<table style="${BODY_TEXT_STYLE}border-collapse:collapse;text-align:left;vertical-align:top;"><tbody>`,
      TOKUSHOHO_ROWS.map(tokushohoRowFragment).join(''),
      '</tbody></table></section></div>',
    ].join('')
  );
  writeFileSync(outPath, html, 'utf8');
  return outPath;
}

function buildAnswersBodyFragment(config: {
  h1: string;
  intro: string;
  sections: ReadonlyArray<{ heading: string; body: string }>;
  faqs?: ReadonlyArray<{ q: string; a: string }>;
}): string {
  const sections = config.sections
    .map(
      (section) =>
        `<section style="margin-bottom:2rem;"><h2 style="font-size:1.125rem;font-weight:var(--font-semibold);margin:0 0 0.5rem;">${escapeHtml(
          section.heading
        )}</h2><p style="${BODY_TEXT_STYLE}">${escapeHtml(section.body)}</p></section>`
    )
    .join('');
  return [
    ANSWER_STYLE_TAG,
    NAV_PLACEHOLDER,
    '<article class="pre-answer">',
    `<h1 class="pre-answer-title">${escapeHtml(config.h1)}</h1>`,
    `<p class="pre-answer-intro">${escapeHtml(config.intro)}</p>`,
    sections,
    faqFragment(config.faqs ?? []),
    '</article>',
  ].join('');
}

export function emitAnswersPages(buildDir: string): string[] {
  const indexPath = join(buildDir, 'index.html');
  const source = readFileSync(indexPath, 'utf8');
  const emitted: string[] = [];

  for (const config of ANSWERS_PAGES.values()) {
    const pathname = `/answers/${config.slug}`;
    const copy: LandingCopy = {
      pathname,
      canonicalPathname: config.canonicalPathname,
      title: config.title,
      description: config.description,
      h1: config.h1,
      subhead: config.intro,
      faqs: [],
    };
    const slug = pathname.replace(/^\//, '');
    const outDir = join(buildDir, slug);
    const outPath = join(outDir, 'index.html');
    mkdirSync(dirname(outPath), { recursive: true });
    let html = rewriteHead(source, copy);
    html = html.replace(
      /<div id="root"><\/div>/,
      () => `<div id="root">${buildAnswersBodyFragment(config)}</div>`
    );
    const jsonLdScripts = [buildArticleJsonLd(config), buildFaqJsonLd(config)]
      .filter((jsonLd) => jsonLd != null)
      .map((jsonLd) => `<script type="application/ld+json">${jsonLd}</script>`)
      .join('\n  ');
    html = html.replace(/<\/head>/, () => `  ${jsonLdScripts}\n</head>`);
    writeFileSync(outPath, html, 'utf8');
    emitted.push(outPath);
  }
  return emitted;
}

if (process.argv[1] && process.argv[1].endsWith('prerenderLandingPages.ts')) {
  const buildDir = join(process.cwd(), 'build');
  const files = emitLandingPages(buildDir);
  for (const file of files) {
    process.stdout.write(`prerendered ${file}\n`);
  }
  const marketplacePage = emitNotionMarketplacePage(buildDir);
  process.stdout.write(`prerendered ${marketplacePage}\n`);
  const convertHubPage = emitConvertHubPage(buildDir);
  process.stdout.write(`prerendered ${convertHubPage}\n`);
  const answerFiles = emitAnswersPages(buildDir);
  for (const file of answerFiles) {
    process.stdout.write(`prerendered ${file}\n`);
  }
  const metaOnlyFiles = emitMetaOnlyPages(buildDir);
  for (const file of metaOnlyFiles) {
    process.stdout.write(`prerendered ${file}\n`);
  }
}
