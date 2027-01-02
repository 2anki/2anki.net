import { vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { isKnownAppRoute } from './knownRoutes';

const SHELL_HTML =
  '<!doctype html><html><head></head><body><div id="root"></div></body></html>';
const HOME_HTML =
  '<!doctype html><html><head></head><body><div id="root"><h1>Turn notes into Anki cards</h1></div></body></html>';
// sendIndex stamps the consent region on the shell before sending it; the
// test requests carry no country header, so the region falls back to eea.
const SERVED_SHELL =
  '<!doctype html><html data-consent-region="eea"><head></head><body><div id="root"></div></body></html>';

vi.mock('../controllers/IndexController/getIndexFileContents', () => ({
  getIndexFileContents: vi.fn(() => SHELL_HTML),
  getHomeFileContents: vi.fn(() => HOME_HTML),
}));
const { buildDir } = vi.hoisted(() => {
  const nodeFs = require('node:fs') as typeof import('node:fs');
  const nodeOs = require('node:os') as typeof import('node:os');
  const nodePath = require('node:path') as typeof import('node:path');
  return {
    buildDir: nodeFs.mkdtempSync(
      nodePath.join(nodeOs.tmpdir(), 'default-router-build-')
    ),
  };
});

vi.mock(
  '../controllers/IndexController/getPrerenderedPage',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../controllers/IndexController/getPrerenderedPage')
      >();
    return {
      getPrerenderedPage: (requestPath: string) =>
        actual.getPrerenderedPage(requestPath, buildDir),
    };
  }
);

const MATH_PAGE_HTML =
  '<!doctype html><html lang="en"><head></head><body><div id="root"><p>LaTeX inside $...$ and $$...$$</p></div></body></html>';

beforeAll(() => {
  fs.mkdirSync(path.join(buildDir, 'markdown-to-anki'), { recursive: true });
  fs.writeFileSync(
    path.join(buildDir, 'markdown-to-anki', 'index.html'),
    MATH_PAGE_HTML
  );
});

afterAll(() => {
  fs.rmSync(buildDir, { recursive: true, force: true });
});

async function buildServer(...middleware: express.RequestHandler[]) {
  const { default: DefaultRouter } = await import('./DefaultRouter');
  const app = express();
  for (const handler of middleware) {
    app.use(handler);
  }
  app.use(DefaultRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('DefaultRouter catch-all status', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  it.each(['/wp-content/', '/wp-includes/l10n/', '/.env.backup'])(
    'serves the shell with 404 for junk path %s',
    async (junkPath) => {
      const res = await fetch(`${url}${junkPath}`);
      const body = await res.text();
      expect(res.status).toBe(404);
      expect(body).toBe(SERVED_SHELL);
    }
  );

  it.each(['/convert/not-a-real-thing', '/notion-to-ank', '/answers/nope'])(
    'returns 404 for an unknown app-shaped path %s',
    async (unknownPath) => {
      const res = await fetch(`${url}${unknownPath}`);
      expect(res.status).toBe(404);
    }
  );

  it.each([
    '/documentation/misc/privacy-policy',
    '/documentation/misc/terms-of-service',
    '/documentation/misc/terms-of-service/',
    '/documentation/reference/privacy',
    '/documentation/reference/terms/',
  ])(
    'prerenders the legal page text into the shell for %s',
    async (legalPath) => {
      const res = await fetch(`${url}${legalPath}`);
      const body = await res.text();
      expect(res.status).toBe(200);
      expect(body).toContain('<main class="legal-prerender"');
      expect(body).toContain('</main></div>');
      expect(body).not.toBe(SERVED_SHELL);
      expect(body).toMatch(
        /<link rel="canonical" href="https:\/\/2anki\.net\/documentation\/reference\/(privacy|terms)\/">/
      );
    }
  );

  it('answers the removed Google Ads conversion feed with a 404 and no data', async () => {
    const res = await fetch(`${url}/api/google-ads/offline-conversions.csv`);
    const body = await res.text();
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type') ?? '').not.toContain('text/csv');
    expect(body).not.toContain('Google Click ID');
  });

  it('mounts no router for the removed deck-sharing survey endpoint', () => {
    const routesDir = __dirname;
    const server = fs.readFileSync(
      path.join(__dirname, '..', 'server.ts'),
      'utf8'
    );
    const routerSources = fs
      .readdirSync(routesDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => fs.readFileSync(path.join(routesDir, name), 'utf8'));

    expect(server).not.toContain('deckDistributionIntentRouter');
    expect(
      routerSources.filter((source) =>
        source.includes('/api/deck-distribution-intent')
      )
    ).toEqual([]);
  });

  it('mounts no router for the removed thin-deck preview endpoint', () => {
    const srcDir = path.join(__dirname, '..');
    const routeFiles = fs
      .readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => path.join(__dirname, name));
    const mounted = [...routeFiles, path.join(srcDir, 'server.ts')].filter(
      (file) => {
        const source = fs.readFileSync(file, 'utf8');
        return (
          source.includes('thin-deck-preview') ||
          source.includes('ThinDeckAiPreviewController')
        );
      }
    );

    expect(mounted).toEqual([]);
  });

  it('301s the old API docs path to the MCP connector page', async () => {
    const res = await fetch(`${url}/documentation/api/docs`, {
      redirect: 'manual',
    });
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('/documentation/reference/mcp/');
  });

  it('gives the homepage its own canonical on top of the shell', async () => {
    const res = await fetch(`${url}/`);
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain(
      '<head><link rel="canonical" href="https://2anki.net/"></head>'
    );
  });

  it.each(['/pricing', '/pricing/', '/convert/csv-to-anki', '/account'])(
    'returns 200 for known route %s',
    async (knownPath) => {
      const res = await fetch(`${url}${knownPath}`);
      const body = await res.text();
      expect(res.status).toBe(200);
      expect(body).toBe(SERVED_SHELL);
    }
  );
});

describe('DefaultRouter session hint', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer(cookieParser()));
  });

  afterAll(() => server.close());

  it('marks the shell signed in when the request carries a token cookie', async () => {
    const res = await fetch(`${url}/`, { headers: { cookie: 'token=abc' } });
    const body = await res.text();
    expect(body).toContain('<html data-consent-region="eea" data-auth="1">');
  });

  it('sends a visitor without a token cookie the home page with its text', async () => {
    const res = await fetch(`${url}/`);
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toBe(
      '<!doctype html><html data-consent-region="eea"><head><link rel="canonical" href="https://2anki.net/"></head><body><div id="root"><h1>Turn notes into Anki cards</h1></div></body></html>'
    );
  });

  it('sends a visitor with a token cookie the empty shell at the home address', async () => {
    const res = await fetch(`${url}/`, { headers: { cookie: 'token=abc' } });
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain('<div id="root"></div>');
  });

  it('serves a signed-in visitor the prerendered legal page, marked signed in', async () => {
    const res = await fetch(`${url}/documentation/reference/privacy`, {
      headers: { cookie: 'token=abc' },
    });
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain('<main class="legal-prerender"');
    expect(body).toContain('data-auth="1"');
  });

  it('serves a signed-in visitor the prerendered math page with its $$ intact', async () => {
    const res = await fetch(`${url}/markdown-to-anki/`, {
      headers: { cookie: 'token=abc' },
    });
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toBe(
      '<!doctype html><html lang="en" data-consent-region="eea" data-auth="1"><head></head><body><div id="root"><p>LaTeX inside $...$ and $$...$$</p></div></body></html>'
    );
  });

  it('leaves the shell unmarked without a token cookie', async () => {
    const res = await fetch(`${url}/`);
    const body = await res.text();
    expect(body).toContain('<html data-consent-region="eea">');
    expect(body).not.toContain('data-auth');
  });
});

describe('DefaultRouter as the last router, for the removed deck-sharing survey POST', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer(
      express.json() as express.RequestHandler,
      cookieParser()
    ));
  });

  afterAll(() => server.close());

  it.each([
    ['signed out', {}],
    ['with a session cookie', { cookie: 'token=abc' }],
  ])(
    'answers a stale survey submit %s with 404',
    async (_label, extraHeaders) => {
      const res = await fetch(`${url}/api/deck-distribution-intent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...extraHeaders },
        body: JSON.stringify({ answer: 'students', upload_key: 'deck.apkg' }),
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(404);
    }
  );

  it.each([
    ['signed out', {}],
    ['with a session cookie', { cookie: 'token=abc' }],
  ])(
    'answers a stale thin-deck preview request %s with 404',
    async (_label, extraHeaders) => {
      const form = new FormData();
      form.append('consent', 'claude');
      form.append('file', new Blob(['notes']), 'notes.pdf');
      const res = await fetch(`${url}/api/upload/thin-deck-preview`, {
        method: 'POST',
        headers: extraHeaders,
        body: form,
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(404);
    }
  );
});

describe('sitemap parity with isKnownAppRoute', () => {
  const sitemap = fs.readFileSync(
    path.resolve(__dirname, '../../web/public/sitemap.xml'),
    'utf8'
  );
  const locPaths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => new URL(match[1]).pathname
  );

  it('extracts every sitemap loc', () => {
    expect(locPaths.length).toBeGreaterThan(30);
  });

  it.each(locPaths)('sitemap path %s passes isKnownAppRoute', (loc) => {
    expect(isKnownAppRoute(loc)).toBe(true);
  });
});

describe('CONVERT_SLUGS parity with the landing config', () => {
  const knownRoutesSrc = fs.readFileSync(
    path.resolve(__dirname, './knownRoutes.ts'),
    'utf8'
  );
  const convertBlock =
    /const CONVERT_SLUGS = new Set<string>\(\[([\s\S]*?)\]\)/.exec(
      knownRoutesSrc
    );
  const convertSlugs = [
    ...(convertBlock?.[1] ?? '').matchAll(/'([^']+)'/g),
  ].map((match) => match[1]);

  const configSrc = fs.readFileSync(
    path.resolve(
      __dirname,
      '../../web/src/pages/ConvertLandingPage/convertLandingConfig.ts'
    ),
    'utf8'
  );
  const mapBlock =
    /CONVERT_LANDING_PAGES[^=]*=\s*new Map\(\[([\s\S]*?)\]\);/.exec(configSrc);
  const configSlugs = new Set(
    [...(mapBlock?.[1] ?? '').matchAll(/\['([^']+)',/g)].map(
      (match) => match[1]
    )
  );

  it('parses a plausible number of convert slugs from both files', () => {
    expect(convertSlugs.length).toBeGreaterThan(20);
    expect(configSlugs.size).toBeGreaterThan(20);
  });

  it.each(convertSlugs)(
    'convert slug %s has a landing config entry',
    (slug) => {
      expect(configSlugs.has(slug)).toBe(true);
    }
  );
});

describe('DefaultRouter contact form attachments', () => {
  let server: http.Server;
  let url: string;
  let seenNames: string[] = [];

  beforeAll(async () => {
    const { default: IndexController } =
      await import('../controllers/IndexController/IndexController');
    vi.spyOn(IndexController.prototype, 'contactUs').mockImplementation(
      async (req, res) => {
        const files = (req.files ?? []) as Express.Multer.File[];
        seenNames = files.map((file) => file.originalname);
        return res.status(200).json({ ok: true });
      }
    );
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  it('keeps a non-ASCII attachment name intact', async () => {
    const form = new FormData();
    form.append('attachments', new Blob(['x']), 'PEDİATRİ.apkg');
    form.append('attachments', new Blob(['y']), '漢字.pdf');

    const res = await fetch(`${url}/api/contact-us`, {
      method: 'POST',
      body: form,
    });

    expect(res.status).toBe(200);
    expect(seenNames).toEqual(['PEDİATRİ.apkg', '漢字.pdf']);
  });
});
