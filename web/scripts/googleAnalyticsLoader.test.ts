import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { emitDocsPages } from './prerenderDocsPages';
import { emitLandingPages, emitMetaOnlyPages } from './prerenderLandingPages';

const indexHtml = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

const DESKTOP_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CUBOT_PHONE =
  'Mozilla/5.0 (Linux; Android 11; Cubot P40) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

function loaderScript(html: string): string {
  const match = html.match(
    /<script id="google-analytics-loader">([\s\S]*?)<\/script>/
  );
  if (match == null) throw new Error('Google Analytics loader script missing');
  return match[1];
}

interface Visit {
  href: string;
  userAgent?: string;
  webdriver?: boolean;
}

interface LoadedTag {
  scriptSources: string[];
  gtagCalls: unknown[][];
}

function visit({
  href,
  userAgent = DESKTOP_CHROME,
  webdriver = false,
}: Visit): LoadedTag {
  const scripts: Array<{ src?: string; onload?: () => void }> = [];
  const gtagCalls: unknown[][] = [];
  const loadListeners: Array<() => void> = [];
  const url = new URL(href);
  runInNewContext(loaderScript(indexHtml), {
    URL,
    Date,
    console,
    location: {
      href: url.href,
      hostname: url.hostname,
    },
    navigator: { userAgent, webdriver },
    gtag: (...args: unknown[]) => gtagCalls.push(args),
    addEventListener: (event: string, listener: () => void) => {
      if (event === 'load') loadListeners.push(listener);
    },
    document: {
      createElement: () => ({}),
      head: {
        appendChild: (element: { src?: string; onload?: () => void }) =>
          scripts.push(element),
      },
    },
  });
  loadListeners.forEach((listener) => listener());
  scripts.forEach((script) => script.onload?.());
  return {
    scriptSources: scripts.map((script) => script.src ?? ''),
    gtagCalls,
  };
}

describe('Google Analytics loader in index.html', () => {
  it('loads the tag and configures the property for a production visitor', () => {
    const tag = visit({ href: 'https://2anki.net/upload?session_id=cs_1' });

    expect(tag.scriptSources).toEqual([
      'https://www.googletagmanager.com/gtag/js?id=G-X6K69TY3EX',
    ]);
    expect(tag.gtagCalls).toContainEqual([
      'config',
      'G-X6K69TY3EX',
      { anonymize_ip: true, page_location: 'https://2anki.net/upload' },
    ]);
    expect(tag.gtagCalls).toContainEqual([
      'config',
      'AW-18513857875',
      { allow_enhanced_conversions: true },
    ]);
  });

  it('loads the tag for a phone whose model name contains "bot"', () => {
    const tag = visit({ href: 'https://2anki.net/', userAgent: CUBOT_PHONE });

    expect(tag.scriptSources).toHaveLength(1);
  });

  it.each([
    'http://localhost:3000/',
    'http://localhost:4173/settings/card-options',
    'http://127.0.0.1:2020/',
    'http://[::1]:3000/',
    'http://203.0.113.7/',
    'https://www.2anki.net/',
    'https://dev.2anki.com/',
    'https://2anki.net.example.com/',
    'https://mirror.example.org/',
  ])('sends nothing from %s', (href) => {
    const tag = visit({ href });

    expect(tag).toEqual({ scriptSources: [], gtagCalls: [] });
  });

  it('sends nothing from an automated browser (Playwright, Puppeteer, Selenium)', () => {
    const tag = visit({ href: 'https://2anki.net/', webdriver: true });

    expect(tag).toEqual({ scriptSources: [], gtagCalls: [] });
  });

  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Mozilla/5.0 (Unknown; Linux x86_64) AppleWebKit/538.1 (KHTML, like Gecko) PhantomJS/2.1.1 Safari/538.1',
  ])('sends nothing for the user agent %s', (userAgent) => {
    const tag = visit({ href: 'https://2anki.net/', userAgent });

    expect(tag).toEqual({ scriptSources: [], gtagCalls: [] });
  });
});

describe('prerendered pages', () => {
  it('carry the same Google Analytics loader as index.html', () => {
    const buildDir = mkdtempSync(join(tmpdir(), '2anki-ga-loader-'));
    writeFileSync(join(buildDir, 'index.html'), indexHtml, 'utf8');
    const emitted = [
      ...emitLandingPages(buildDir),
      ...emitMetaOnlyPages(buildDir),
      ...emitDocsPages(buildDir),
    ];

    expect(emitted.length).toBeGreaterThan(0);
    const loaders = new Set(
      emitted.map((path) => loaderScript(readFileSync(path, 'utf8')))
    );
    expect([...loaders]).toEqual([loaderScript(indexHtml)]);
  });
});
