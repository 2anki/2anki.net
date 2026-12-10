import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answersWithRedirect,
  directoriesServedWithSlashRedirect,
  internalPath,
} from './internalLinkRedirects';

const WEB_SRC = join(__dirname, '../src');

// Files another open pull request is rewriting, with the pull request. Their
// links get the trailing slash once that work lands; until then a link in
// them is not counted. Each entry must still hold a redirecting link, and the
// list must match its ceiling exactly, so it only shrinks.
const AWAITING_OPEN_REDESIGN = new Map([
  ['pages/DownloadsPage/DownloadsPage.tsx', '#5583'],
  [
    'pages/DownloadsPage/components/ConversionResult/ConversionResult.tsx',
    '#5583',
  ],
  ['pages/DownloadsPage/components/MonthlyLimitPartialNotice.tsx', '#5583'],
  ['pages/LimitPage/LimitPage.tsx', '#5582, #5583'],
  ['pages/LimitPage/LimitWall.tsx', '#5582, #5583'],
  ['pages/PhotoToFlashcardsPage/PhotoToFlashcardsPage.tsx', '#5567'],
  ['pages/UploadPage/components/UploadForm/UploadForm.tsx', '#5583'],
]);
const AWAITING_CEILING = 7;

// A path passed as the sign-in `redirect=` value, not followed as a link.
// Changing it would mint new /login?redirect=... URLs for crawlers.
const SIGN_IN_RETURN_VALUES = new Set([
  'pages/PricingPage/PricingPage.tsx: /pricing?${query}',
]);

const LINK_IN_CODE =
  /(?:\b(?:[A-Za-z_]*(?:href|Href|HREF)|to)\s*[=:]\s*\{?\s*|\bnavigate\(\s*|\?\?\s*)['"`]((?:https:\/\/2anki\.net)?\/[^'"`\s$]*)/g;
const URL_WITH_QUERY_IN_CODE =
  /['"`]((?:https:\/\/2anki\.net)?\/[\w\-/]*[?#][^'"`\s]*)/g;
const LINK_IN_MARKDOWN = /\]\(((?:https:\/\/2anki\.net)?\/[^)\s]*)\)/g;

interface FoundLink {
  file: string;
  href: string;
}

function sourceFiles(): string[] {
  return readdirSync(WEB_SRC, { recursive: true })
    .map(String)
    .filter((file) => /\.(tsx?|md)$/.test(file))
    .filter((file) => !/\.(test|spec)\.tsx?$/.test(file))
    .map((file) => file.split(sep).join('/'));
}

function linksIn(file: string): FoundLink[] {
  const text = readFileSync(join(WEB_SRC, file), 'utf8');
  const patterns = file.endsWith('.md')
    ? [LINK_IN_MARKDOWN]
    : [LINK_IN_CODE, URL_WITH_QUERY_IN_CODE];
  return patterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => ({ file, href: match[1] }))
  );
}

const allLinks = sourceFiles().flatMap(linksIn);

describe('server redirects the link check knows about', () => {
  it('finds the prerendered pages and their directories', () => {
    const directories = directoriesServedWithSlashRedirect();
    expect(directories.has('/upload')).toBe(true);
    expect(directories.has('/documentation/cards/markdown')).toBe(true);
    expect(directories.size).toBeGreaterThan(100);
  });

  it.each([
    ['/pricing', true],
    ['/pricing?source=x', true],
    ['/documentation/help/limits#top', true],
    ['https://2anki.net/templates', true],
    ['/transform', true],
    ['/features/pdf', true],
    ['/pricing/', false],
    ['/pricing/?source=x', false],
    ['/documentation/help/limits/#top', false],
    ['/login', false],
    ['/downloads', false],
    ['https://example.com/pricing', false],
  ])('%s answers with a redirect: %s', (href, expected) => {
    expect(answersWithRedirect(href)).toBe(expected);
  });

  it('reads a path out of a relative or 2anki.net link only', () => {
    expect(internalPath('/a/b?c#d')).toBe('/a/b');
    expect(internalPath('https://2anki.net/a/')).toBe('/a/');
    expect(internalPath('//cdn.example.com/a')).toBe(null);
  });
});

describe('internal links in web/src', () => {
  it('finds the links it checks', () => {
    expect(allLinks.length).toBeGreaterThan(300);
  });

  it('point at the final URL, not one the server redirects', () => {
    const redirecting = allLinks
      .filter((link) => !AWAITING_OPEN_REDESIGN.has(link.file))
      .filter((link) => answersWithRedirect(link.href))
      .map((link) => `${link.file}: ${link.href}`)
      .filter((link) => !SIGN_IN_RETURN_VALUES.has(link));
    expect(redirecting).toEqual([]);
  });

  it('keeps each sign-in return exception matched to a real value', () => {
    const found = new Set(allLinks.map((link) => `${link.file}: ${link.href}`));
    expect(
      [...SIGN_IN_RETURN_VALUES].filter((link) => !found.has(link))
    ).toEqual([]);
  });

  it('leaves no file on the waiting list once its links are fixed', () => {
    const stillWaiting = new Set(
      allLinks
        .filter((link) => answersWithRedirect(link.href))
        .map((link) => link.file)
    );
    const cleared = [...AWAITING_OPEN_REDESIGN.keys()].filter(
      (file) => !stillWaiting.has(file)
    );
    expect(cleared).toEqual([]);
  });

  it('takes no new file onto the waiting list', () => {
    expect(AWAITING_OPEN_REDESIGN.size).toBe(AWAITING_CEILING);
  });
});
