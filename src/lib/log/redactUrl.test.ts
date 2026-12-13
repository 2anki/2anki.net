import { redactPageUrl, redactUrlsInText } from './redactUrl';

describe('redactPageUrl', () => {
  it.each([
    ['https://2anki.net/', 'https://2anki.net/'],
    ['https://2anki.net/upload', 'https://2anki.net/upload'],
    ['https://2anki.net/upload/?ref=mcp#top', 'https://2anki.net/upload'],
    [
      'https://2anki.net/users/r/3f9c1a7e-5b2d-4c1e-9a7f-0d2e4b6c8a1f',
      'https://2anki.net/users/r/:id',
    ],
    ['https://2anki.net/s/9f8e7d6c', 'https://2anki.net/s/:id'],
    [
      'https://2anki.net/auth/magic?token=abcDEF123456',
      'https://2anki.net/auth/magic',
    ],
    [
      'https://2anki.net/upload?pass_session=cs_live_a1B2c3D4e5F6g7',
      'https://2anki.net/upload',
    ],
    ['https://2anki.net/mindmaps/4821', 'https://2anki.net/mindmaps/:id'],
    [
      'https://2anki.net/preview/apkg/My%20Deck',
      'https://2anki.net/preview/apkg/:id',
    ],
    [
      'https://2anki.net/answers/pdf-to-anki',
      'https://2anki.net/answers/pdf-to-anki',
    ],
    ['http://localhost:3000/upload?x=1', 'http://localhost:3000/upload'],
  ])('stores %s as %s', (raw, stored) => {
    expect(redactPageUrl(raw)).toBe(stored);
  });

  it.each(['not a url', 'javascript:alert(1)', 'chrome-extension://abc/x'])(
    'stores no page for %s',
    (raw) => {
      expect(redactPageUrl(raw)).toBeNull();
    }
  );
});

describe('redactUrlsInText', () => {
  it('drops the token from a page address inside a message', () => {
    expect(
      redactUrlsInText(
        'Network error on https://2anki.net/users/r/abcdef12?token=s3cr3t while saving'
      )
    ).toBe('Network error on https://2anki.net/users/r/:id while saving');
  });

  it('keeps script names and positions in a stack', () => {
    const stack = [
      'TypeError: x is undefined',
      '    at load (https://2anki.net/assets/index-AbC12xY.js:12:345)',
      '    at https://2anki.net/assets/UploadForm-9dE8f.js:1:2',
    ].join('\n');

    expect(redactUrlsInText(stack)).toBe(stack);
  });

  it('drops the query from a script address in a stack but keeps its position', () => {
    expect(
      redactUrlsInText(
        '    at n (https://2anki.net/assets/a-B1.js?v=abc123:4:5)'
      )
    ).toBe('    at n (https://2anki.net/assets/a-B1.js:4:5)');
  });

  it.each([
    "Cannot read properties of undefined (reading 'id')",
    'Expected 1/2 of text/html // got 3 / 4',
  ])('leaves text without an address alone: %s', (text) => {
    expect(redactUrlsInText(text)).toBe(text);
  });

  it.each([
    [
      'an upper-case scheme',
      'Failed on HTTPS://2anki.net/users/r/abcdef12?token=s3cr3t now',
      'Failed on https://2anki.net/users/r/:id now',
    ],
    [
      'a protocol-relative address',
      'Failed on //2anki.net/users/r/abcdef12?token=s3cr3t now',
      'Failed on //2anki.net/users/r/:id now',
    ],
    [
      'a rooted path',
      'HTTP error! GET /api/shares/3f9c1a7e-5b2d-4c1e-9a7f-0d2e4b6c8a1f/meta status: 500',
      'HTTP error! GET /api/shares/:id/meta status: 500',
    ],
    [
      'a rooted path with a query',
      'GET /auth/magic?token=s3cr3t failed',
      'GET /auth/magic failed',
    ],
  ])('drops the token from %s', (_label, text, redacted) => {
    expect(redactUrlsInText(text)).toBe(redacted);
  });

  it('keeps no digits of a query value that look like a stack position', () => {
    expect(
      redactUrlsInText(
        'Failed on https://2anki.net/auth/magic?token=abc:123456'
      )
    ).toBe('Failed on https://2anki.net/auth/magic');
  });

  it('keeps nothing of a query value after a closing parenthesis', () => {
    expect(
      redactUrlsInText('Failed on https://2anki.net/upload?token=ab)cdef now')
    ).toBe('Failed on https://2anki.net/upload now');
  });

  it('keeps the parenthesis that closes a stack frame with a query', () => {
    expect(
      redactUrlsInText(
        '    at n (https://2anki.net/assets/a-B1.js?v=abc123:4:5)'
      )
    ).toBe('    at n (https://2anki.net/assets/a-B1.js:4:5)');
  });

  it('leaves extension and bundler addresses in a stack alone', () => {
    const stack = [
      '    at chrome-extension://abcdef/content.js:1:2',
      '    at webpack-internal:///./src/index.js:3:4',
    ].join('\n');

    expect(redactUrlsInText(stack)).toBe(stack);
  });

  it('redacts a query holding a long run of closing parentheses in bounded time', () => {
    const message = `Failed on /a?${')'.repeat(10_000)}x`;

    const start = performance.now();
    const redacted = redactUrlsInText(message);
    const elapsedMs = performance.now() - start;

    expect(redacted).toBe('Failed on /a');
    expect(elapsedMs).toBeLessThan(50);
  });
});
