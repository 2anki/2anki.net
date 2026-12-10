import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const webRoot = join(__dirname, '..');
const indexHtml = readFileSync(join(webRoot, 'index.html'), 'utf8');
const appRoutes = readFileSync(join(webRoot, 'src', 'App.tsx'), 'utf8');

const GA_ID = 'G-X6K69TY3EX';
const ADS_ID = 'AW-18513857875';
const SECRET = 'SeCrEt-7f3a9c';

function loaderScript(): string {
  const scripts = [...indexHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
  const loader = scripts.find((match) =>
    match[1].includes('googletagmanager.com/gtag/js')
  );
  if (loader == null) throw new Error('Google tag loader script missing');
  return loader[1];
}

interface Sent {
  calls: unknown[][];
  pageLocation: (tagId: string) => unknown;
  pageReferrer: (tagId: string) => unknown;
}

function land(href: string, referrer = ''): Sent {
  const calls: unknown[][] = [];
  const loadListeners: Array<() => void> = [];
  const scripts: Array<{ onload?: () => void }> = [];
  const url = new URL(href);
  runInNewContext(loaderScript(), {
    URL,
    Date,
    console,
    decodeURIComponent,
    location: { href: url.href, hostname: url.hostname },
    navigator: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      webdriver: false,
    },
    gtag: (...args: unknown[]) => calls.push(args),
    addEventListener: (event: string, listener: () => void) => {
      if (event === 'load') loadListeners.push(listener);
    },
    document: {
      referrer,
      createElement: () => ({}),
      head: {
        appendChild: (element: { onload?: () => void }) =>
          scripts.push(element),
      },
    },
  });
  loadListeners.forEach((listener) => listener());
  scripts.forEach((script) => script.onload?.());
  const config = (tagId: string) => {
    const call = calls.find(
      (args) => args[0] === 'config' && args[1] === tagId
    );
    if (call == null) throw new Error(`${tagId} was not configured`);
    return call[2] as Record<string, unknown>;
  };
  return {
    calls,
    pageLocation: (tagId) => config(tagId).page_location,
    pageReferrer: (tagId) => config(tagId).page_referrer,
  };
}

const SECRET_QUERY_LINKS = [
  ['a magic-link token', `/auth/magic?token=${SECRET}&redirect=%2Fupload`],
  ['a held-deck claim token', `/account/claim?token=${SECRET}&kind=pass`],
  ['an email-change token', `/account/email-change?token=${SECRET}`],
  [
    'a Stripe checkout session',
    `/upload?checkout=success&session_id=${SECRET}`,
  ],
  ['a pass checkout session', `/upload?pass_session=${SECRET}`],
  [
    'a claim link inside a sign-in bounce',
    `/login?next=%2Faccount%2Fclaim%3Ftoken%3D${SECRET}`,
  ],
  [
    'an MCP authorize state',
    `/login?redirect=%2Fmcp%2Fauthorize%3Fstate%3D${SECRET}`,
  ],
  ['an uploaded file name', `/chat?from=upload&filename=${SECRET}.pdf`],
  ['an unknown parameter', `/pricing?code=${SECRET}`],
  ['a fragment', `/upload#access_token=${SECRET}`],
] as const;

const SECRET_PATH_LINKS = [
  ['password reset', `/users/r/${SECRET}`, '/users/r/:id'],
  ['shared deck', `/s/${SECRET}`, '/s/:token'],
  ['shared deck, mixed case', `/S/${SECRET}/`, '/s/:token'],
  ['stored upload preview', `/preview/apkg/${SECRET}`, '/preview/apkg/:key'],
  [
    'Notion database preview',
    `/preview/database/${SECRET}`,
    '/preview/database/:id',
  ],
  ['Notion page preview', `/preview/${SECRET}`, '/preview/:id'],
  ['mindmap', `/mindmaps/${SECRET}`, '/mindmaps/:id'],
  ['template editor', `/templates/edit/${SECRET}`, '/templates/edit/:id'],
  ['rules', `/rules/${SECRET}?from=notion`, '/rules/:id'],
] as const;

describe('what Google Analytics and Google Ads receive as the page URL', () => {
  it.each(SECRET_QUERY_LINKS)(
    'sends only the path for a URL with %s in it',
    (_name, path) => {
      const sent = land(`https://2anki.net${path}`);

      expect(JSON.stringify(sent.calls)).not.toContain(SECRET);
      expect(sent.pageLocation(GA_ID)).toBe(
        `https://2anki.net${new URL(path, 'https://2anki.net').pathname}`
      );
      expect(sent.pageLocation(ADS_ID)).toBe(sent.pageLocation(GA_ID));
    }
  );

  it.each(SECRET_PATH_LINKS)(
    'sends the %s route template instead of its path',
    (_name, path, template) => {
      const sent = land(`https://2anki.net${path}`);

      expect(JSON.stringify(sent.calls)).not.toContain(SECRET);
      expect(sent.pageLocation(GA_ID)).toBe(`https://2anki.net${template}`);
      expect(sent.pageLocation(ADS_ID)).toBe(`https://2anki.net${template}`);
    }
  );

  it('keeps campaign tags, ad click ids and internal ref/source exactly as they arrived, in order', () => {
    const query =
      'utm_source=newsletter&utm_medium=email&utm_campaign=spring%20sale&utm_term=anki+cards&utm_content=hero&utm_id=42&gclid=Cj0KCQ_abc-123&gbraid=0AAAAA_x&wbraid=1BBB-y&ref=upload-limit-wall&source=paywall';
    const sent = land(
      `https://2anki.net/pricing?token=${SECRET}&${query}#plans`
    );

    expect(sent.pageLocation(GA_ID)).toBe(`https://2anki.net/pricing?${query}`);
    expect(sent.pageLocation(ADS_ID)).toBe(
      `https://2anki.net/pricing?${query}`
    );
  });

  it('keeps a campaign landing on a secret route, without the secret', () => {
    const sent = land(
      `https://2anki.net/s/${SECRET}?utm_source=reddit&gclid=abc`
    );

    expect(sent.pageLocation(GA_ID)).toBe(
      'https://2anki.net/s/:token?utm_source=reddit&gclid=abc'
    );
  });

  it('leaves public pages untouched', () => {
    const sent = land('https://2anki.net/convert/pdf-to-anki');

    expect(sent.pageLocation(GA_ID)).toBe(
      'https://2anki.net/convert/pdf-to-anki'
    );
  });

  it('covers every route in App.tsx whose path carries a value', () => {
    const publicSlugRoutes = new Set(['/answers/:slug', '/convert/:slug']);
    const valueRoutes = [...appRoutes.matchAll(/path="([^"]*:[^"]*)"/g)].map(
      (match) => match[1]
    );

    expect(valueRoutes.length).toBeGreaterThan(5);
    for (const route of valueRoutes) {
      const href = `https://2anki.net${route.replace(/:\w+/g, SECRET)}`;
      const sent = JSON.stringify(land(href).calls);
      if (publicSlugRoutes.has(route)) {
        expect(sent, route).toContain(SECRET);
      } else {
        expect(sent, route).not.toContain(SECRET);
      }
    }
  });
});

describe('what Google Analytics and Google Ads receive as the referrer', () => {
  it.each([
    [
      'a magic link',
      `https://2anki.net/auth/magic?token=${SECRET}`,
      'https://2anki.net/auth/magic',
    ],
    [
      'an email-change link',
      `https://2anki.net/account/email-change?token=${SECRET}`,
      'https://2anki.net/account/email-change',
    ],
    [
      'a password reset page',
      `https://2anki.net/users/r/${SECRET}`,
      'https://2anki.net/users/r/:id',
    ],
    [
      'a shared deck page',
      `https://2anki.net/s/${SECRET}#x`,
      'https://2anki.net/s/:token',
    ],
  ])(
    'reduces %s on 2anki.net to the page it was',
    (_name, referrer, expected) => {
      const sent = land('https://2anki.net/account', referrer);

      expect(JSON.stringify(sent.calls)).not.toContain(SECRET);
      expect(sent.pageReferrer(GA_ID)).toBe(expected);
      expect(sent.pageReferrer(ADS_ID)).toBe(expected);
    }
  );

  it('reduces another site to its address, the part that names the source', () => {
    const sent = land(
      'https://2anki.net/',
      `https://mail.example.com/inbox/${SECRET}?q=${SECRET}`
    );

    expect(JSON.stringify(sent.calls)).not.toContain(SECRET);
    expect(sent.pageReferrer(GA_ID)).toBe('https://mail.example.com/');
  });

  it('keeps an app referrer, such as a mail app, as its source', () => {
    const sent = land(
      'https://2anki.net/',
      'android-app://com.google.android.gm/'
    );

    expect(sent.pageReferrer(GA_ID)).toBe(
      'android-app://com.google.android.gm/'
    );
  });

  it('sends an empty referrer when the visit has none', () => {
    const sent = land('https://2anki.net/');

    expect(sent.pageReferrer(GA_ID)).toBe('');
  });
});

describe('what stays the same', () => {
  it('configures the same two tags with their existing settings', () => {
    const sent = land('https://2anki.net/');

    expect(sent.calls.map((args) => args.slice(0, 2))).toEqual([
      ['js', expect.any(Date)],
      ['config', GA_ID],
      ['config', ADS_ID],
    ]);
    expect(sent.calls[1][2]).toMatchObject({ anonymize_ip: true });
    expect(sent.calls[2][2]).toMatchObject({
      allow_enhanced_conversions: true,
    });
  });
});
