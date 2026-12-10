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
const ROUTE_CHANGE_SETTLE_MS = 1000;

function loaderScript(): string {
  const match = indexHtml.match(
    /<script id="google-analytics-loader">([\s\S]*?)<\/script>/
  );
  if (match == null) throw new Error('google-analytics-loader script missing');
  return match[1];
}

interface Page {
  page_location: string;
  page_referrer: string;
  page_title: string;
}

interface Visit {
  calls: unknown[][];
  config: (tagId: string) => Record<string, unknown>;
  sent: (tagId: string) => Record<string, unknown>;
  history: {
    pushState: (...args: unknown[]) => unknown;
    replaceState: (...args: unknown[]) => unknown;
  };
  historyCalls: Array<{ method: string; self: unknown; args: unknown[] }>;
  navigate: (method: 'pushState' | 'replaceState', path: string) => void;
  goBackTo: (path: string) => void;
  wait: (ms: number) => void;
  pageViews: () => Page[];
}

function land(href: string, referrer = '', title = '2anki'): Visit {
  const calls: unknown[][] = [];
  const loadListeners: Array<() => void> = [];
  const popstateListeners: Array<() => void> = [];
  const scripts: Array<{ onload?: () => void }> = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  let now = 0;
  let nextTimer = 1;
  const url = new URL(href);
  const location = {
    href: url.href,
    hostname: url.hostname,
    host: url.host,
    protocol: url.protocol,
  };
  const document = {
    referrer,
    title,
    createElement: () => ({}),
    head: {
      appendChild: (element: { onload?: () => void }) => scripts.push(element),
    },
  };
  const moveTo = (path: string) => {
    location.href = new URL(path, location.href).href;
  };
  const historyCalls: Array<{
    method: string;
    self: unknown;
    args: unknown[];
  }> = [];
  const history = {
    pushState(this: unknown, ...args: unknown[]) {
      historyCalls.push({ method: 'pushState', self: this, args });
      moveTo(args[2] as string);
      return 'pushed';
    },
    replaceState(this: unknown, ...args: unknown[]) {
      historyCalls.push({ method: 'replaceState', self: this, args });
      moveTo(args[2] as string);
      return 'replaced';
    },
  };
  runInNewContext(loaderScript(), {
    URL,
    Date,
    console,
    location,
    history,
    document,
    navigator: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      webdriver: false,
    },
    gtag: (...args: unknown[]) => calls.push(args),
    addEventListener: (event: string, listener: () => void) => {
      if (event === 'load') loadListeners.push(listener);
      if (event === 'popstate') popstateListeners.push(listener);
    },
    setTimeout: (run: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  });
  loadListeners.forEach((listener) => listener());
  scripts.forEach((script) => script.onload?.());

  const wait = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.run();
      }
    }
  };
  const config = (tagId: string) => {
    const call = calls.find(
      (args) => args[0] === 'config' && args[1] === tagId
    );
    if (call == null) throw new Error(`${tagId} was not configured`);
    return call[2] as Record<string, unknown>;
  };
  return {
    calls,
    config,
    sent: (tagId) => ({
      ...Object.assign(
        {},
        ...calls
          .filter((args) => args[0] === 'set' && typeof args[1] === 'object')
          .map((args) => args[1] as Record<string, unknown>)
      ),
      ...config(tagId),
    }),
    history,
    historyCalls,
    navigate: (method, path) => history[method](null, '', path),
    goBackTo: (path) => {
      moveTo(path);
      popstateListeners.forEach((listener) => listener());
    },
    wait,
    pageViews: () =>
      calls
        .filter((args) => args[0] === 'event' && args[1] === 'page_view')
        .map((args) => args[2] as Page),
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
  ['a cross-domain linker id', `/pricing?_gl=1*${SECRET}`],
  ['a fragment', `/upload#access_token=${SECRET}`],
] as const;

const SECRET_PATH_LINKS = [
  ['password reset', `/users/r/${SECRET}`, '/users/r/:id'],
  ['shared deck', `/s/${SECRET}`, '/s/:token'],
  ['shared deck, mixed case', `/S/${SECRET}/`, '/s/:token'],
  ['shared deck, doubled slash', `//s/${SECRET}`, '/s/:token'],
  ['shared deck, encoded segment', `/%73/${SECRET}`, '/s/:token'],
  ['stored upload preview', `/preview/apkg/${SECRET}`, '/preview/apkg/:key'],
  [
    'Notion database preview',
    `/preview/database/${SECRET}`,
    '/preview/database/:id',
  ],
  ['Notion page preview', `/preview/${SECRET}`, '/preview/:id'],
  ['mindmap', `/mindmaps/${SECRET}`, '/mindmaps/:id'],
  ['template editor', `/templates/edit/${SECRET}`, '/templates/edit/:id'],
  ['rules', `/rules/${SECRET}?title=${SECRET}`, '/rules/:id'],
] as const;

describe('what Google Analytics and Google Ads receive on the first page view', () => {
  it.each(SECRET_QUERY_LINKS)(
    'sends only the path for a URL with %s in it',
    (_name, path) => {
      const visit = land(`https://2anki.net${path}`);
      const pathname = new URL(path, 'https://2anki.net').pathname;

      expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
      expect(visit.sent(GA_ID).page_location).toBe(
        `https://2anki.net${pathname}`
      );
      expect(visit.sent(ADS_ID).page_location).toBe(
        `https://2anki.net${pathname}`
      );
    }
  );

  it.each(SECRET_PATH_LINKS)(
    'sends the %s route template as its URL and title',
    (_name, path, template) => {
      const visit = land(`https://2anki.net${path}`);

      expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
      for (const tagId of [GA_ID, ADS_ID]) {
        expect(visit.sent(tagId)).toMatchObject({
          page_location: `https://2anki.net${template}`,
          page_title: template,
        });
      }
    }
  );

  it('sends a fixed title for the template editor, whose tab names the template', () => {
    const visit = land(
      `https://2anki.net/templates/edit/12`,
      '',
      `Edit ${SECRET} — 2anki`
    );

    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
    expect(visit.sent(GA_ID).page_title).toBe('/templates/edit/:id');
  });

  it('sends the path as the title on pages without a value in the path, never the tab title', () => {
    const visit = land(
      'https://2anki.net/pricing?utm_source=x',
      '',
      `${SECRET} — 2anki`
    );

    expect(visit.sent(GA_ID).page_title).toBe('/pricing');
    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
  });

  it('keeps campaign tags, ad click ids and internal ref/source exactly as they arrived, in order', () => {
    const query =
      'utm_source=newsletter&utm_medium=email&utm_campaign=spring%20sale&utm_term=anki+cards&utm_content=hero&utm_id=42&utm_source_platform=dv360&gclid=Cj0KCQ_abc-123&gclsrc=aw.ds&dclid=CJ-x_1&gbraid=0AAAAA_x&wbraid=1BBB-y&gad_source=1&gad_campaignid=2233445566&ref=upload-limit-wall&source=paywall';
    const visit = land(
      `https://2anki.net/pricing?token=${SECRET}&${query}&srsltid=${SECRET}#plans`
    );

    expect(visit.sent(GA_ID).page_location).toBe(
      `https://2anki.net/pricing?${query}`
    );
    expect(visit.sent(ADS_ID).page_location).toBe(
      `https://2anki.net/pricing?${query}`
    );
  });

  it.each([
    [
      'plan or credit pack',
      `/upload?checkout=success&session_id=cs_live_${SECRET}`,
      '/upload',
    ],
    ['pass', `/upload?pass_session=cs_live_${SECRET}`, '/upload'],
    [
      'credit pack',
      `/upload?credits=added&session_id=cs_live_${SECRET}`,
      '/upload',
    ],
    [
      'Auto Sync',
      `/ankify/setup?checkout=success&session_id=cs_live_${SECRET}`,
      '/ankify/setup',
    ],
  ])(
    'keeps the Checkout session of a returning %s buyer out of both tags',
    (_buyer, path, cleaned) => {
      const visit = land(
        `https://2anki.net${path}`,
        `https://checkout.stripe.com/c/pay/cs_live_${SECRET}#fid`
      );

      expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
      for (const tagId of [GA_ID, ADS_ID]) {
        expect(visit.sent(tagId)).toMatchObject({
          page_location: `https://2anki.net${cleaned}`,
          page_referrer: 'https://checkout.stripe.com/',
        });
      }
    }
  );

  it('keeps a campaign landing on a secret route, without the secret', () => {
    const visit = land(
      `https://2anki.net/s/${SECRET}?utm_source=reddit&gclid=abc&gad_source=1`
    );

    expect(visit.sent(GA_ID).page_location).toBe(
      'https://2anki.net/s/:token?utm_source=reddit&gclid=abc&gad_source=1'
    );
  });

  it('keeps the connector tag on the plans link an MCP client opens, and drops its limit, arm and hold details', () => {
    const visit = land(
      'https://2anki.net/pricing/?ref=mcp&k=limit&a=b&held_until=2026-12-31&r=1'
    );

    expect(visit.sent(GA_ID).page_location).toBe(
      'https://2anki.net/pricing?ref=mcp'
    );
  });

  it.each([
    ['https://2anki.net/upload/', 'https://2anki.net/upload'],
    ['https://2anki.net/upload', 'https://2anki.net/upload'],
    [
      'https://2anki.net/upload//?utm_source=x',
      'https://2anki.net/upload?utm_source=x',
    ],
    [
      'https://2anki.net/documentation/start/',
      'https://2anki.net/documentation/start',
    ],
    ['https://2anki.net/', 'https://2anki.net/'],
  ])('reports %s as one page without a trailing slash', (href, expected) => {
    const visit = land(href);

    expect(visit.sent(GA_ID).page_location).toBe(expected);
    expect(visit.sent(GA_ID).page_title).toBe(new URL(expected).pathname);
  });

  it('drops the trailing slash from a same-site referrer too', () => {
    const visit = land(
      'https://2anki.net/upload',
      'https://2anki.net/pricing/'
    );

    expect(visit.sent(GA_ID).page_referrer).toBe('https://2anki.net/pricing');
  });

  it('leaves public pages untouched', () => {
    const visit = land('https://2anki.net/convert/pdf-to-anki');

    expect(visit.sent(GA_ID).page_location).toBe(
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
      const visit = land('https://2anki.net/account', referrer);

      expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
      expect(visit.sent(GA_ID).page_referrer).toBe(expected);
      expect(visit.sent(ADS_ID).page_referrer).toBe(expected);
    }
  );

  it('reduces another site to its address, the part that names the source', () => {
    const visit = land(
      'https://2anki.net/',
      `https://mail.example.com/inbox/${SECRET}?q=${SECRET}`
    );

    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
    expect(visit.sent(GA_ID).page_referrer).toBe('https://mail.example.com/');
  });

  it('keeps an app referrer, such as a mail app, as its source', () => {
    const visit = land(
      'https://2anki.net/',
      'android-app://com.google.android.gm/'
    );

    expect(visit.sent(GA_ID).page_referrer).toBe(
      'android-app://com.google.android.gm/'
    );
  });

  it('sends an empty referrer when the visit has none', () => {
    const visit = land('https://2anki.net/');

    expect(visit.sent(GA_ID).page_referrer).toBe('');
  });
});

describe('what Google Analytics receives when the app changes route', () => {
  it.each([
    ['a mindmap', '/mindmaps', `/mindmaps/${SECRET}`, '/mindmaps/:id'],
    [
      'a stored upload preview',
      '/downloads',
      `/preview/apkg/${SECRET}`,
      '/preview/apkg/:key',
    ],
    ['a Notion page preview', '/notion', `/preview/${SECRET}`, '/preview/:id'],
    [
      'rules opened from Notion search, with the page title in the URL',
      '/notion',
      `/rules/${SECRET}?title=${SECRET}&returnTo=%2Fnotion%3Fq%3D${SECRET}`,
      '/rules/:id',
    ],
  ])('sends one cleaned page view for %s', (_name, from, to, template) => {
    const visit = land(`https://2anki.net${from}`);

    visit.navigate('pushState', to);
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    const cleaned = {
      page_location: `https://2anki.net${template}`,
      page_referrer: `https://2anki.net${from}`,
      page_title: template,
    };
    expect(visit.pageViews()).toEqual([{ send_to: GA_ID, ...cleaned }]);
    expect(visit.calls).toContainEqual(['set', cleaned]);
    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
  });

  it.each([GA_ID, ADS_ID])(
    'makes later %s events carry the new cleaned page, since no tag setting outranks it',
    (tagId) => {
      const visit = land(
        'https://2anki.net/mindmaps?utm_source=x',
        'https://2anki.net/'
      );

      visit.navigate('pushState', `/mindmaps/${SECRET}`);
      visit.wait(ROUTE_CHANGE_SETTLE_MS);

      expect(visit.config(tagId)).not.toHaveProperty('page_location');
      expect(visit.config(tagId)).not.toHaveProperty('page_referrer');
      expect(visit.config(tagId)).not.toHaveProperty('page_title');
      expect(visit.sent(tagId)).toMatchObject({
        page_location: 'https://2anki.net/mindmaps/:id',
        page_referrer: 'https://2anki.net/mindmaps?utm_source=x',
        page_title: '/mindmaps/:id',
      });
    }
  );

  it('sends the first page view with the cleaned landing address and its ad parameters', () => {
    const visit = land(
      `https://2anki.net/pricing/?gclid=G-1&gad_source=1&token=${SECRET}`
    );

    const firstSet = visit.calls.find((args) => args[0] === 'set');
    const firstConfig = visit.calls.findIndex((args) => args[0] === 'config');
    expect(visit.calls.indexOf(firstSet as unknown[])).toBeLessThan(
      firstConfig
    );
    expect(firstSet?.[1]).toEqual({
      page_location: 'https://2anki.net/pricing?gclid=G-1&gad_source=1',
      page_referrer: '',
      page_title: '/pricing',
    });
  });

  it.each(['pushState', 'replaceState'] as const)(
    'leaves %s working as before: same arguments, same this, same result',
    (method) => {
      const visit = land('https://2anki.net/');
      const state = { idx: 3 };

      const result = visit.history[method](state, '', '/upload');

      expect(result).toBe(method === 'pushState' ? 'pushed' : 'replaced');
      expect(visit.historyCalls).toEqual([
        { method, self: visit.history, args: [state, '', '/upload'] },
      ]);
    }
  );

  it('sends no page view when only a dropped query parameter changes', () => {
    const visit = land('https://2anki.net/pricing');

    visit.navigate('replaceState', '/pricing?interval=year');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);
    visit.navigate('replaceState', `/notion?q=${SECRET}`);
    visit.wait(ROUTE_CHANGE_SETTLE_MS);
    visit.navigate('replaceState', `/notion?q=${SECRET}x`);
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews().map((page) => page.page_location)).toEqual([
      'https://2anki.net/notion',
    ]);
    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
  });

  it('drops the trailing slash on an in-app move too', () => {
    const visit = land('https://2anki.net/');

    visit.navigate('pushState', '/upload/');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews()[0].page_location).toBe('https://2anki.net/upload');
  });

  it('counts a redirect chain as one page view, like Google’s own listener', () => {
    const visit = land('https://2anki.net/');

    visit.navigate('pushState', '/search');
    visit.wait(10);
    visit.navigate('replaceState', '/notion');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews()).toEqual([
      {
        send_to: GA_ID,
        page_location: 'https://2anki.net/notion',
        page_referrer: 'https://2anki.net/',
        page_title: '/notion',
      },
    ]);
  });

  it('sends nothing until the route has settled', () => {
    const visit = land('https://2anki.net/');

    visit.navigate('pushState', '/upload');
    visit.wait(ROUTE_CHANGE_SETTLE_MS - 1);

    expect(visit.pageViews()).toEqual([]);
  });

  it('sends nothing when only the fragment changes', () => {
    const visit = land('https://2anki.net/settings/card-options');

    visit.navigate('pushState', '/settings/card-options#cloze');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews()).toEqual([]);
  });

  it('sends a cleaned page view on back and forward', () => {
    const visit = land(`https://2anki.net/mindmaps/${SECRET}`);

    visit.navigate('pushState', '/mindmaps');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);
    visit.goBackTo(`/mindmaps/${SECRET}`);
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews().map((page) => page.page_location)).toEqual([
      'https://2anki.net/mindmaps',
      'https://2anki.net/mindmaps/:id',
    ]);
    expect(visit.pageViews()[1].page_referrer).toBe(
      'https://2anki.net/mindmaps'
    );
    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
  });

  it('sends no stale tab title naming a template when leaving the template editor', () => {
    const visit = land(
      'https://2anki.net/templates/edit/12',
      '',
      `Edit ${SECRET} — 2anki`
    );

    visit.navigate('pushState', '/templates');
    visit.wait(ROUTE_CHANGE_SETTLE_MS);

    expect(visit.pageViews()[0].page_title).toBe('/templates');
    expect(JSON.stringify(visit.calls)).not.toContain(SECRET);
  });
});

describe('what stays the same', () => {
  it('configures the same two tags with their existing settings', () => {
    const visit = land('https://2anki.net/');

    expect(
      visit.calls
        .filter((args) => args[0] !== 'set')
        .map((args) => args.slice(0, 2))
    ).toEqual([
      ['js', expect.any(Date)],
      ['config', GA_ID],
      ['config', ADS_ID],
    ]);
    expect(visit.config(GA_ID)).toMatchObject({ anonymize_ip: true });
    expect(visit.config(ADS_ID)).toMatchObject({
      allow_enhanced_conversions: true,
    });
  });
});
