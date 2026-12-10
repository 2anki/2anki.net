import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import { emitDocsPages } from './prerenderDocsPages';
import {
  emitAnswersPages,
  emitConvertHubPage,
  emitLandingPages,
  emitMetaOnlyPages,
  emitNotionMarketplacePage,
  emitTokushohoPage,
} from './prerenderLandingPages';

const indexHtml = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

const SCRIPT_IDS = [
  'consent-mode-defaults',
  'legacy-host-redirect',
  'google-analytics-loader',
] as const;
type ScriptId = (typeof SCRIPT_IDS)[number];

const DESKTOP_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PEOPLE_USER_AGENTS = [
  DESKTOP_CHROME,
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.97;FBBV/620000000]',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 357.0.0.25.101 Android',
  'Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 trill_370504 BytedanceWebview/d8a21c6 musical_ly_2023705040',
  'Mozilla/5.0 (Linux; Android 11; Cubot P40) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
];

const BOT_TOKENS = [
  'Googlebot',
  'AdsBot-Google',
  'Google-InspectionTool',
  'bingbot',
  'YandexBot',
  'DuckDuckBot',
  'Baiduspider',
  'Applebot',
  'Slurp',
  'AhrefsBot',
  'SemrushBot',
  'MJ12bot',
  'DotBot',
  'PetalBot',
  'Bytespider',
  'GPTBot',
  'ClaudeBot',
  'CCBot',
  'PerplexityBot',
  'facebookexternalhit',
  'HeadlessChrome',
  'PhantomJS',
  'Chrome-Lighthouse',
];

const PRODUCTION_HOST = '2anki.net';
const REDIRECTED_HOSTS = [
  'www.2anki.net',
  '2anki.com',
  'www.2anki.com',
  'notion.2anki.com',
  'notion.2anki.net',
  'notion2anki.alemayhu.com',
];

function inlineScript(html: string, id: ScriptId): string {
  const match = html.match(
    new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`)
  );
  if (match == null) throw new Error(`${id} script missing`);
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
  runInNewContext(inlineScript(indexHtml, 'google-analytics-loader'), {
    URL,
    Date,
    console,
    location: {
      href: url.href,
      hostname: url.hostname,
    },
    navigator: { userAgent, webdriver },
    history: { pushState: () => {}, replaceState: () => {} },
    gtag: (...args: unknown[]) => gtagCalls.push(args),
    addEventListener: (event: string, listener: () => void) => {
      if (event === 'load') loadListeners.push(listener);
    },
    document: {
      referrer: '',
      title: '2anki',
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

function legacyRedirect(href: string): string | null {
  const url = new URL(href);
  let replacedWith: string | null = null;
  const sandbox: Record<string, unknown> = {
    location: {
      hostname: url.hostname,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      replace: (target: string) => {
        replacedWith = target;
      },
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(inlineScript(indexHtml, 'legacy-host-redirect'), sandbox);
  return replacedWith;
}

function consentDefaults(): { dataLayer: unknown[][]; gtag: unknown } {
  const sandbox: Record<string, unknown> = {
    document: {
      cookie: '',
      documentElement: { getAttribute: () => 'other' },
    },
  };
  runInNewContext(inlineScript(indexHtml, 'consent-mode-defaults'), sandbox);
  return {
    dataLayer: (sandbox.dataLayer as ArrayLike<unknown>[]).map((entry) =>
      Array.from(entry)
    ),
    gtag: sandbox.gtag,
  };
}

const NOTHING_SENT: LoadedTag = { scriptSources: [], gtagCalls: [] };

describe('Google Analytics loader in index.html', () => {
  it('loads the tag and configures the property for a production visitor', () => {
    const tag = visit({ href: 'https://2anki.net/upload?session_id=cs_1' });

    expect(tag.scriptSources).toEqual([
      'https://www.googletagmanager.com/gtag/js?id=G-X6K69TY3EX',
    ]);
    expect(tag.gtagCalls).toContainEqual([
      'config',
      'G-X6K69TY3EX',
      {
        anonymize_ip: true,
        page_location: 'https://2anki.net/upload',
        page_referrer: '',
        page_title: '/upload',
      },
    ]);
    expect(tag.gtagCalls).toContainEqual([
      'config',
      'AW-18513857875',
      {
        allow_enhanced_conversions: true,
        page_location: 'https://2anki.net/upload',
        page_referrer: '',
        page_title: '/upload',
      },
    ]);
  });

  it.each(PEOPLE_USER_AGENTS)('loads the tag for the user agent %s', (ua) => {
    const tag = visit({ href: 'https://2anki.net/', userAgent: ua });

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
    'https://templates.2anki.net/',
    'https://2anki.net.example.com/',
    'https://mirror.example.org/',
  ])('sends nothing from %s', (href) => {
    expect(visit({ href })).toEqual(NOTHING_SENT);
  });

  it('sends nothing from an automated browser (Playwright, Puppeteer, Selenium)', () => {
    const tag = visit({ href: 'https://2anki.net/', webdriver: true });

    expect(tag).toEqual(NOTHING_SENT);
  });

  it.each(BOT_TOKENS)('sends nothing for a user agent naming %s', (token) => {
    const userAgent = `Mozilla/5.0 (compatible; ${token}/1.0; +https://example.com/bot)`;

    expect(visit({ href: 'https://2anki.net/', userAgent })).toEqual(
      NOTHING_SENT
    );
  });
});

describe('hosts the production server answers with the app', () => {
  it('counts visitors on the canonical host without redirecting them', () => {
    expect(legacyRedirect(`https://${PRODUCTION_HOST}/upload`)).toBeNull();
    expect(
      visit({ href: `https://${PRODUCTION_HOST}/` }).scriptSources
    ).toEqual(['https://www.googletagmanager.com/gtag/js?id=G-X6K69TY3EX']);
  });

  it.each(REDIRECTED_HOSTS)(
    'sends visitors on %s to 2anki.net, keeping the path, so they are counted there',
    (host) => {
      expect(legacyRedirect(`https://${host}/upload?view=template#top`)).toBe(
        'https://2anki.net/upload?view=template#top'
      );
    }
  );
});

describe('Consent Mode defaults', () => {
  it('still define the gtag stub and push the consent default on hosts that send nothing', () => {
    const { dataLayer, gtag } = consentDefaults();

    expect(typeof gtag).toBe('function');
    expect(dataLayer).toEqual([
      [
        'consent',
        'default',
        {
          ad_storage: 'granted',
          ad_user_data: 'granted',
          ad_personalization: 'granted',
          analytics_storage: 'granted',
          wait_for_update: 500,
        },
      ],
    ]);
  });
});

describe('prerendered pages', () => {
  const buildDir = mkdtempSync(join(tmpdir(), '2anki-ga-loader-'));

  afterAll(() => {
    rmSync(buildDir, { recursive: true, force: true });
  });

  it('from every emitter carry the same consent, redirect and analytics scripts as index.html', () => {
    writeFileSync(join(buildDir, 'index.html'), indexHtml, 'utf8');
    const emittedByEmitter = {
      emitLandingPages: emitLandingPages(buildDir),
      emitNotionMarketplacePage: [emitNotionMarketplacePage(buildDir)],
      emitConvertHubPage: [emitConvertHubPage(buildDir)],
      emitAnswersPages: emitAnswersPages(buildDir),
      emitMetaOnlyPages: emitMetaOnlyPages(buildDir),
      emitTokushohoPage: [emitTokushohoPage(buildDir)],
      emitDocsPages: emitDocsPages(buildDir),
    };

    for (const [emitter, paths] of Object.entries(emittedByEmitter)) {
      expect(paths.length, emitter).toBeGreaterThan(0);
      for (const path of paths) {
        const html = readFileSync(path, 'utf8');
        for (const id of SCRIPT_IDS) {
          expect(inlineScript(html, id), `${emitter} ${path} ${id}`).toBe(
            inlineScript(indexHtml, id)
          );
        }
      }
    }
  }, 60_000);
});
