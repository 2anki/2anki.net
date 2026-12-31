import { Request } from 'express';
import { getRedirect } from './getRedirect';

const createMockRequest = (
  redirectParam?: string,
  bodyRedirect?: string
): Request => {
  return {
    query: redirectParam ? { redirect: redirectParam } : {},
    body: bodyRedirect ? { redirect: bodyRedirect } : {},
  } as Request;
};

describe('getRedirect security tests', () => {
  describe('should return safe default for missing redirect', () => {
    it('should return /upload when no redirect param', () => {
      const req = createMockRequest();
      expect(getRedirect(req)).toBe('/upload');
    });

    it('should return /upload when redirect param is undefined', () => {
      const req = createMockRequest(undefined);
      expect(getRedirect(req)).toBe('/upload');
    });
  });

  describe('should allow valid internal paths', () => {
    const validPaths = [
      '/notion',
      '/search',
      '/upload',
      '/downloads',
      '/favorites',
      '/templates',
      '/pricing',
      '/settings',
      '/anki',
      '/card-options',
      '/print',
      '/photo-to-deck',
    ];

    validPaths.forEach((path) => {
      it(`should allow valid internal path: ${path}`, () => {
        const req = createMockRequest(path);
        expect(getRedirect(req)).toBe(path);
      });
    });
  });

  describe('should collapse subpaths to their allowlisted section root', () => {
    const subpaths: [string, string][] = [
      ['/search/results', '/search'],
      ['/templates/new', '/templates'],
      ['/notion/some-page-id', '/notion'],
      ['/notion/../../etc/passwd', '/notion'],
    ];

    subpaths.forEach(([input, expected]) => {
      it(`collapses ${input} to ${expected}`, () => {
        const req = createMockRequest(input);
        expect(getRedirect(req)).toBe(expected);
      });
    });
  });

  describe('returning to a claim after sign-in', () => {
    it('allows the bare claim page', () => {
      expect(getRedirect(createMockRequest('/account/claim'))).toBe(
        '/account/claim'
      );
    });

    it.each([
      '/account/claim?token=claim-token',
      '/account/claim?token=claim-token&kind=pass',
      '/account/claim#token=claim-token',
    ])('never carries a claim token, so %s falls back to /upload', (path) => {
      expect(getRedirect(createMockRequest(path))).toBe('/upload');
    });

    it('keeps the rest of the account section off the list', () => {
      expect(getRedirect(createMockRequest('/account/email-change'))).toBe(
        '/upload'
      );
    });
  });

  describe('returning to the account page after sign-in', () => {
    it('allows the bare account page', () => {
      expect(getRedirect(createMockRequest('/account'))).toBe('/account');
    });

    it.each([
      '/account/',
      '/account?credits=added&session_id=cs_test_1',
      '/account#token=claim-token',
      '/account/../admin',
      '/accounts',
      '//evil.com/account',
      '/\\evil.com/account',
      'https://evil.com/account',
    ])(
      'accepts only the exact address, so %s falls back to /upload',
      (path) => {
        expect(getRedirect(createMockRequest(path))).toBe('/upload');
      }
    );
  });

  describe('should block malicious redirects', () => {
    const maliciousUrls = [
      'http://evil.com',
      'https://evil.com',
      'https://malicious.example.com',
      'https://2anki.net.evil.com',
      'https://app.2anki.net.attacker.com',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.com',
      '/\\evil.com',
      'https://phishing-site.com',
    ];

    maliciousUrls.forEach((url) => {
      it(`should block malicious URL: ${url}`, () => {
        const req = createMockRequest(url);
        expect(getRedirect(req)).toBe('/upload');
      });
    });
  });

  describe('should allow legitimate external domains', () => {
    const legitimateUrls = [
      'https://2anki.net',
      'https://2anki.com',
      'https://notion.2anki.com',
    ];

    legitimateUrls.forEach((url) => {
      it(`should allow legitimate domain: ${url}`, () => {
        const req = createMockRequest(url);
        expect(getRedirect(req)).toBe(url);
      });
    });
  });

  describe('should refuse hosts that no longer serve the app', () => {
    it.each([
      'https://dev.notion2anki.alemayhu.com',
      'https://dev.2anki.net',
      'https://notion.2anki.net',
      'https://notion.2anki.net/',
      'https://dev.notion.2anki.net',
      'https://staging.2anki.net',
      'https://app.2anki.net',
      'https://templates.2anki.net',
      'https://templates.2anki.net/',
    ])('falls back to /upload for %s', (url) => {
      const req = createMockRequest(url);
      expect(getRedirect(req)).toBe('/upload');
    });
  });

  describe('should block invalid paths', () => {
    const invalidPaths = [
      '/admin',
      '/config',
      '/secret',
      '/api/internal',
      '/../../etc/passwd',
      '/malicious',
      '/printer',
      '/photo-to-deck-copy',
    ];

    invalidPaths.forEach((path) => {
      it(`should block invalid internal path: ${path}`, () => {
        const req = createMockRequest(path);
        expect(getRedirect(req)).toBe('/upload');
      });
    });
  });

  describe('should handle edge cases', () => {
    it('should block empty string', () => {
      const req = createMockRequest('');
      expect(getRedirect(req)).toBe('/upload');
    });

    it('should block invalid URL formats', () => {
      const req = createMockRequest('not-a-url');
      expect(getRedirect(req)).toBe('/upload');
    });

    it('should block non-HTTPS external URLs (except localhost)', () => {
      const req = createMockRequest('http://2anki.net');
      expect(getRedirect(req)).toBe('/upload');
    });
  });

  describe('should carry the deck-ready download link through sign in', () => {
    it('keeps the full download path so the email link survives login', () => {
      const req = createMockRequest('/api/download/u/owner-1234-uuid.apkg');
      expect(getRedirect(req)).toBe('/api/download/u/owner-1234-uuid.apkg');
    });

    it('reads the download path from the request body as well', () => {
      const req = createMockRequest(
        undefined,
        '/api/download/u/owner-1234-uuid.apkg'
      );
      expect(getRedirect(req)).toBe('/api/download/u/owner-1234-uuid.apkg');
    });

    const unsafeDownloadTargets = [
      '/api/download/u/../../../admin',
      '/api/download/u/..',
      '/api/download/u/%2e%2e',
      '/api/download/u/%2F%2F',
      '/api/download/u/deck.apkg?next=/admin',
      '/api/download/u/deck.apkg#/admin',
      '/api/download/u/..\\evil',
      '/api/download/u/deck\r\nSet-Cookie: x=1',
      '/api/download/u/deck\nLocation: //evil.com',
      'https://evil.com/api/download/u/x',
    ];
    unsafeDownloadTargets.forEach((target) => {
      it(`blocks an unsafe download target: ${JSON.stringify(target)}`, () => {
        const req = createMockRequest(target);
        expect(getRedirect(req)).toBe('/upload');
      });
    });

    const offSiteTargets = ['/\\evil', '//evil', '/\r\n/evil'];
    offSiteTargets.forEach((target) => {
      it(`blocks an off-site target: ${JSON.stringify(target)}`, () => {
        const req = createMockRequest(target);
        expect(getRedirect(req)).toBe('/upload');
      });
    });
  });

  describe('should return a connector to the authorize screen after sign in', () => {
    const authorizeUrl =
      '/mcp/authorize?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=s1&code_challenge=abc&code_challenge_method=S256';

    it('keeps the full authorize URL, query included', () => {
      const req = createMockRequest(authorizeUrl);
      expect(getRedirect(req)).toBe(authorizeUrl);
    });

    it('keeps the full authorize URL from the request body', () => {
      const req = createMockRequest(undefined, authorizeUrl);
      expect(getRedirect(req)).toBe(authorizeUrl);
    });

    const lookAlikes = [
      '//evil.com/mcp/authorize?client_id=c1',
      '/\\evil.com/mcp/authorize',
      'https://evil.com/mcp/authorize?client_id=c1',
      '/mcp/authorizeX?client_id=c1',
      '/mcp/authorize/../admin',
    ];
    lookAlikes.forEach((target) => {
      it(`blocks an authorize look-alike: ${JSON.stringify(target)}`, () => {
        const req = createMockRequest(target);
        expect(getRedirect(req)).toBe('/upload');
      });
    });
  });

  describe('should return a pricing visitor to the plan view they left', () => {
    const kept: [string, string][] = [
      ['/pricing?ref=mcp', '/pricing?ref=mcp&r=1'],
      ['/pricing/?ref=mcp', '/pricing?ref=mcp&r=1'],
      ['/pricing?interval=year', '/pricing?interval=year'],
      ['/pricing?ref=mcp&interval=year', '/pricing?ref=mcp&interval=year&r=1'],
      ['/pricing?interval=year&ref=mcp', '/pricing?ref=mcp&interval=year&r=1'],
      ['/pricing#auto-sync', '/pricing#auto-sync'],
      ['/pricing?ref=mcp#auto-sync', '/pricing?ref=mcp&r=1#auto-sync'],
    ];
    kept.forEach(([input, expected]) => {
      it(`keeps ${input} as ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    it('reads the pricing return from the request body as well', () => {
      const req = createMockRequest(undefined, '/pricing?ref=mcp');
      expect(getRedirect(req)).toBe('/pricing?ref=mcp&r=1');
    });

    const stripped: [string, string][] = [
      ['/pricing?ref=evil', '/pricing'],
      ['/pricing?ref=MCP', '/pricing'],
      ['/pricing?interval=month', '/pricing'],
      ['/pricing?next=https://evil.com', '/pricing'],
      ['/pricing?ref=mcp&next=https://evil.com', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&ref=evil', '/pricing?ref=mcp&r=1'],
      ['/pricing#javascript:alert(1)', '/pricing'],
      ['/pricing?ref=mcp#other', '/pricing?ref=mcp&r=1'],
    ];
    stripped.forEach(([input, expected]) => {
      it(`drops anything outside the allowlist: ${input} -> ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    const offSite: [string, string][] = [
      ['//evil.com/pricing?ref=mcp', '/upload'],
      ['/\\evil.com/pricing?ref=mcp', '/upload'],
      ['https://evil.com/pricing?ref=mcp', '/upload'],
      ['/pricingX?ref=mcp', '/upload'],
      ['/pricing/../admin?ref=mcp', '/pricing'],
    ];
    offSite.forEach(([target, expected]) => {
      it(`keeps no pricing params for a look-alike: ${JSON.stringify(target)}`, () => {
        expect(getRedirect(createMockRequest(target))).toBe(expected);
      });
    });
  });

  describe('should return a connector arrival with its saved-deck context', () => {
    const kept: [string, string][] = [
      [
        '/pricing?ref=mcp&held_until=2026-11-25&k=partial&a=b',
        '/pricing?ref=mcp&k=partial&a=b&held_until=2026-11-25&r=1',
      ],
      [
        '/pricing/?ref=mcp&k=held&a=a&held_until=2028-02-29',
        '/pricing?ref=mcp&k=held&a=a&held_until=2028-02-29&r=1',
      ],
      ['/pricing?ref=mcp&k=limit&a=a', '/pricing?ref=mcp&k=limit&a=a&r=1'],
      ['/pricing?ref=mcp&k=photo&a=b', '/pricing?ref=mcp&k=photo&a=b&r=1'],
      ['/pricing?ref=MCP&k=photo&a=b', '/pricing?k=photo&a=b'],
      [
        '/pricing?ref=mcp&held_until=2026-11-25',
        '/pricing?ref=mcp&held_until=2026-11-25&r=1',
      ],
      [
        '/pricing?ref=mcp&interval=year&k=partial&a=b#auto-sync',
        '/pricing?ref=mcp&interval=year&k=partial&a=b&r=1#auto-sync',
      ],
      ['/pricing?k=partial&a=b', '/pricing?k=partial&a=b'],
      [
        '/pricing?ref=mcp&k=partial&k=held&a=b&a=a',
        '/pricing?ref=mcp&k=partial&a=b&r=1',
      ],
    ];
    kept.forEach(([input, expected]) => {
      it(`keeps ${input} as ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    const stripped: [string, string][] = [
      ['/pricing?ref=mcp&held_until=2026-13-40', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&held_until=2026-02-30', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&held_until=2026-11-25T00:00Z', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&held_until=%3Cscript%3E', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&k=upgrade&a=c', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&k=PARTIAL&a=B', '/pricing?ref=mcp&r=1'],
      [
        '/pricing?ref=mcp&k=partial%26next%3D%2F%2Fevil.com&a=b',
        '/pricing?ref=mcp&a=b&r=1',
      ],
      [
        '/pricing?ref=mcp&k=partial&a=b&user=42&token=abc&next=//evil.com',
        '/pricing?ref=mcp&k=partial&a=b&r=1',
      ],
      [
        '/pricing?ref=mcp&a=b%0D%0ALocation:%20//evil.com',
        '/pricing?ref=mcp&r=1',
      ],
      ['/pricing?ref=mcp&k%3Dpartial', '/pricing?ref=mcp&r=1'],
    ];
    stripped.forEach(([input, expected]) => {
      it(`drops what does not validate: ${input} -> ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    it('reads the connector return from the request body as well', () => {
      const req = createMockRequest(
        undefined,
        '/pricing?ref=mcp&k=held&a=b&held_until=2026-11-25'
      );
      expect(getRedirect(req)).toBe(
        '/pricing?ref=mcp&k=held&a=b&held_until=2026-11-25&r=1'
      );
    });

    const marked: [string, string][] = [
      ['/pricing?ref=mcp&r=1', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&k=held&a=a&r=1', '/pricing?ref=mcp&k=held&a=a&r=1'],
      ['/pricing?ref=mcp&r=2', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&r=', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&r=1&r=1&r=2', '/pricing?ref=mcp&r=1'],
      ['/pricing?ref=mcp&r=javascript:alert(1)', '/pricing?ref=mcp&r=1'],
      ['/pricing?r=1', '/pricing'],
      ['/pricing?k=partial&a=b&r=1', '/pricing?k=partial&a=b'],
    ];
    marked.forEach(([input, expected]) => {
      it(`marks a connector return once, with the literal r=1: ${input} -> ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });
  });

  describe('should return a visitor to the limit page they signed in from', () => {
    const kept: [string, string][] = [
      ['/limit', '/limit'],
      ['/limit/', '/limit'],
      ['/limit?kind=card_count', '/limit?kind=card_count'],
      ['/limit?kind=file_size', '/limit?kind=file_size'],
      ['/limit/?kind=card_count', '/limit?kind=card_count'],
    ];
    kept.forEach(([input, expected]) => {
      it(`keeps ${input} as ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    it('reads the limit return from the request body as well', () => {
      const req = createMockRequest(undefined, '/limit?kind=card_count');
      expect(getRedirect(req)).toBe('/limit?kind=card_count');
    });

    const stripped: [string, string][] = [
      ['/limit?kind=evil', '/limit'],
      ['/limit?kind=__proto__', '/limit'],
      ['/limit?cards=240', '/limit'],
      ['/limit?ref=limit-wall', '/limit'],
      [
        '/limit?kind=card_count&next=https://evil.com',
        '/limit?kind=card_count',
      ],
      ['/limit?kind=card_count&kind=evil', '/limit?kind=card_count'],
      ['/limit#javascript:alert(1)', '/limit'],
    ];
    stripped.forEach(([input, expected]) => {
      it(`drops anything outside the allowlist: ${input} -> ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    const anonymousWall = [
      '/limit?kind=anonymous',
      '/limit?kind=anonymous&cards=240',
      '/limit/?kind=anonymous',
    ];
    anonymousWall.forEach((target) => {
      it(`sends a visitor who hit the signed-out wall back to upload: ${target}`, () => {
        expect(getRedirect(createMockRequest(target))).toBe('/upload');
      });
    });

    const offSite = [
      '/limit/anything',
      '/limit/anything?kind=card_count',
      '//evil.com',
      '//evil.com/limit',
      '/\\evil.com/limit',
      'https://evil.com/limit',
      'https://evil.com/limit?kind=anonymous',
      '/limitless',
      '/limit\r\nLocation: //evil.com',
    ];
    offSite.forEach((target) => {
      it(`refuses a limit look-alike: ${JSON.stringify(target)}`, () => {
        expect(getRedirect(createMockRequest(target))).toBe('/upload');
      });
    });
  });

  describe('should return a visitor to the rules page they signed in from', () => {
    const pageId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const compactPageId = '1a2b3c4d5e6f4a7b8c9d0e1f2a3b4c5d';
    const kept: [string, string][] = [
      [`/rules/${pageId}`, `/rules/${pageId}`],
      [`/rules/${compactPageId}`, `/rules/${compactPageId}`],
      [`/rules/${pageId.toUpperCase()}`, `/rules/${pageId.toUpperCase()}`],
      [
        `/rules/${pageId}?returnTo=%2Ffavorites`,
        `/rules/${pageId}?returnTo=%2Ffavorites`,
      ],
      [
        `/rules/${pageId}?returnTo=%2Fpreview%2F${pageId}`,
        `/rules/${pageId}?returnTo=%2Fpreview%2F${pageId}`,
      ],
      [
        `/rules/${pageId}?returnTo=/card-options`,
        `/rules/${pageId}?returnTo=%2Fcard-options`,
      ],
      [
        `/rules/${pageId}?type=database&returnTo=%2Fnotion`,
        `/rules/${pageId}?type=database&returnTo=%2Fnotion`,
      ],
      [
        `/rules/${pageId}?type=page&returnTo=%2Fsearch`,
        `/rules/${pageId}?type=page&returnTo=%2Fsearch`,
      ],
      [`/rules/${pageId}?type=page`, `/rules/${pageId}?type=page`],
    ];
    kept.forEach(([input, expected]) => {
      it(`keeps ${input} as ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    it('reads the rules return from the request body as well', () => {
      const req = createMockRequest(undefined, `/rules/${pageId}`);
      expect(getRedirect(req)).toBe(`/rules/${pageId}`);
    });

    const stripped: [string, string][] = [
      [`/rules/${pageId}?title=Organic%20Chemistry`, `/rules/${pageId}`],
      [`/rules/${pageId}?q=biology`, `/rules/${pageId}`],
      [
        `/rules/${pageId}?title=Organic%20Chemistry&returnTo=%2Ffavorites`,
        `/rules/${pageId}?returnTo=%2Ffavorites`,
      ],
      [`/rules/${pageId}?returnTo=%2Fnotion%3Fq%3Dbiology`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=%2F%2Fevil.com`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=%2F%5Cevil.com`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=https%3A%2F%2Fevil.com`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=javascript%3Aalert(1)`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=%2Fa%2F..%2Fadmin`, `/rules/${pageId}`],
      [`/rules/${pageId}?returnTo=%2F`, `/rules/${pageId}`],
      [`/rules/${pageId}?next=https://evil.com`, `/rules/${pageId}`],
      [`/rules/${pageId}?type=evil`, `/rules/${pageId}`],
      [`/rules/${pageId}?type=PAGE`, `/rules/${pageId}`],
      [`/rules/${pageId}?type=evil&type=page`, `/rules/${pageId}`],
      [`/rules/${pageId}?type=page&type=evil`, `/rules/${pageId}?type=page`],
      [
        `/rules/${pageId}?type=page%26returnTo%3D%2F%2Fevil.com`,
        `/rules/${pageId}`,
      ],
      [
        `/rules/${pageId}?type=page%0d%0aLocation:%20//evil.com`,
        `/rules/${pageId}`,
      ],
      [
        `/rules/${pageId}?type=evil&returnTo=%2Fnotion`,
        `/rules/${pageId}?returnTo=%2Fnotion`,
      ],
      [`/rules/${pageId}#javascript:alert(1)`, `/rules/${pageId}`],
      [
        `/rules/${pageId}?returnTo=%2Ffavorites\r\nLocation: //evil.com`,
        `/rules/${pageId}`,
      ],
    ];
    stripped.forEach(([input, expected]) => {
      it(`drops anything outside the allowlist: ${JSON.stringify(input)} -> ${expected}`, () => {
        expect(getRedirect(createMockRequest(input))).toBe(expected);
      });
    });

    const refused = [
      '/rules',
      '/rules/',
      '/rules/page-123',
      '/rules/123',
      `/rules/${pageId}x`,
      `/rules/${pageId}/`,
      `/rules/${pageId}/extra`,
      `/rules/${pageId}/../../admin`,
      `/rules/../${pageId}`,
      `/rules/%2e%2e/admin`,
      `/rules/${pageId}%2F..%2Fadmin`,
      `/rules/%2F%2Fevil.com`,
      `/rules/%2f%2fevil.com`,
      `/rules/%5Cevil.com`,
      '/rules//evil.com',
      `/rules//${pageId}`,
      '/rules/\\evil.com',
      `/rules/\\${pageId}`,
      `//evil.com/rules/${pageId}`,
      `/\\evil.com/rules/${pageId}`,
      `https://evil.com/rules/${pageId}`,
      `javascript:alert(1)//rules/${pageId}`,
      `/rules/${pageId}\r\nLocation: //evil.com`,
      `/rules/ ${pageId}`,
      `/rulesx/${pageId}`,
    ];
    refused.forEach((target) => {
      it(`refuses a rules look-alike: ${JSON.stringify(target)}`, () => {
        expect(getRedirect(createMockRequest(target))).toBe('/upload');
      });
    });
  });

  describe('should read redirect from request body as fallback', () => {
    it('returns body redirect when query param is absent', () => {
      const req = createMockRequest(undefined, '/card-options');
      expect(getRedirect(req)).toBe('/card-options');
    });

    it('prefers query param over body when both present', () => {
      const req = createMockRequest('/upload', '/card-options');
      expect(getRedirect(req)).toBe('/upload');
    });

    it('blocks invalid body redirect', () => {
      const req = createMockRequest(undefined, '//evil.com');
      expect(getRedirect(req)).toBe('/upload');
    });

    it('blocks javascript: scheme in body redirect', () => {
      const req = createMockRequest(undefined, 'javascript:alert(1)');
      expect(getRedirect(req)).toBe('/upload');
    });
  });
});
