import { parseFirstTouch } from './parseFirstTouch';

describe('parseFirstTouch', () => {
  it('extracts a landing path and referrer hostname from a valid cookie', () => {
    const raw = JSON.stringify({
      landingPath: '/pdf-to-anki',
      referrer: 'chatgpt.com',
    });
    expect(parseFirstTouch(raw)).toEqual({
      signupOrigin: '/pdf-to-anki',
      signupReferrer: 'chatgpt.com',
    });
  });

  it('accepts multi-segment landing paths the legacy allowlist rejected', () => {
    const raw = JSON.stringify({ landingPath: '/blog/notion-to-anki' });
    expect(parseFirstTouch(raw).signupOrigin).toBe('/blog/notion-to-anki');
  });

  it('lowercases the referrer hostname', () => {
    const raw = JSON.stringify({
      landingPath: '/',
      referrer: 'Perplexity.AI',
    });
    expect(parseFirstTouch(raw).signupReferrer).toBe('perplexity.ai');
  });

  it('returns nulls for a non-string input', () => {
    expect(parseFirstTouch(undefined)).toEqual({
      signupOrigin: null,
      signupReferrer: null,
    });
  });

  it('returns nulls for malformed JSON', () => {
    expect(parseFirstTouch('{not-json')).toEqual({
      signupOrigin: null,
      signupReferrer: null,
    });
  });

  it('rejects a landing path with markup, quotes, or control characters', () => {
    for (const path of [
      '/upload<script>',
      '/a"b',
      '/a\nb',
      '/answers/pdf?x=1',
      '/a b',
    ]) {
      const raw = JSON.stringify({ landingPath: path, referrer: null });
      expect(parseFirstTouch(raw).signupOrigin).toBeNull();
    }
  });

  it('rejects a landing path that does not start with a slash', () => {
    const raw = JSON.stringify({ landingPath: 'pdf-to-anki' });
    expect(parseFirstTouch(raw).signupOrigin).toBeNull();
  });

  it('rejects a landing path longer than 200 characters', () => {
    const raw = JSON.stringify({ landingPath: `/${'a'.repeat(200)}` });
    expect(parseFirstTouch(raw).signupOrigin).toBeNull();
  });

  it('rejects a referrer with a path or query to avoid storing a full URL', () => {
    const raw = JSON.stringify({
      landingPath: '/',
      referrer: 'chatgpt.com/share/abc?ref=1',
    });
    expect(parseFirstTouch(raw).signupReferrer).toBeNull();
  });

  it('rejects a referrer hostname longer than 100 characters', () => {
    const raw = JSON.stringify({
      landingPath: '/',
      referrer: `${'a'.repeat(101)}.com`,
    });
    expect(parseFirstTouch(raw).signupReferrer).toBeNull();
  });

  it.each([
    ['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10/', '/s/'],
    ['/S/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users/r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/Users/R/9f3a2b1c8d7e6f5a4b3c2d1e/extra', '/users/r/'],
    ['//s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['///S//0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users//r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['//Users///R/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/s%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['%2Fs%2f0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users%2Fr%2F9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/users/r%252F9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/%2F%2FS%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
  ])(
    'drops the bearer token from a share or password reset landing path %s',
    (landingPath, expected) => {
      const raw = JSON.stringify({ landingPath, referrer: null });
      expect(parseFirstTouch(raw).signupOrigin).toBe(expected);
    }
  );

  it.each([
    ['/download/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['/download//0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10/bulk', '/download/'],
    ['%2Fdownload%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['/v/9f3a2b1c8d7e6f5a4b3c2d1e', '/v/'],
    ['//V/9f3a2b1c8d7e6f5a4b3c2d1e', '/v/'],
    ['/api/users/magic/9f3a2b1c8d7e6f5a4b3c2d1e', '/api/users/magic/'],
    [
      '/api/mcp/decks/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10/download',
      '/api/mcp/decks/',
    ],
  ])(
    'drops the capability id from a download, session, magic link or MCP deck landing path %s',
    (landingPath, expected) => {
      const raw = JSON.stringify({ landingPath, referrer: null });
      expect(parseFirstTouch(raw).signupOrigin).toBe(expected);
    }
  );

  it.each([
    '/',
    '/pricing',
    '/pdf-to-anki',
    '/step1-anki',
    '/convert/docx-to-anki',
    '/answers/notion-toggle-to-anki',
    '/documentation/getting-started',
    '/mcp',
    '/s',
    '/share/abc',
    '/users',
  ])('keeps the non-bearer landing path %s as it was', (landingPath) => {
    const raw = JSON.stringify({ landingPath, referrer: null });
    expect(parseFirstTouch(raw).signupOrigin).toBe(landingPath);
  });

  it.each(['/pricing%2Fextra', '/convert%2Fdocx-to-anki', '/s?x=1'])(
    'still refuses the non-bearer landing path %s',
    (landingPath) => {
      const raw = JSON.stringify({ landingPath, referrer: null });
      expect(parseFirstTouch(raw).signupOrigin).toBeNull();
    }
  );

  it('keeps a non-bearer landing path with repeated slashes as it was', () => {
    const raw = JSON.stringify({ landingPath: '//pricing', referrer: null });
    expect(parseFirstTouch(raw).signupOrigin).toBe('//pricing');
  });

  it('keeps a valid landing path even when the referrer is invalid', () => {
    const raw = JSON.stringify({
      landingPath: '/quizlet-to-anki',
      referrer: 'not a host',
    });
    expect(parseFirstTouch(raw)).toEqual({
      signupOrigin: '/quizlet-to-anki',
      signupReferrer: null,
    });
  });
});
