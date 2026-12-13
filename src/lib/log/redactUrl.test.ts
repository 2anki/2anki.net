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

  it('leaves text without an address alone', () => {
    expect(
      redactUrlsInText("Cannot read properties of undefined (reading 'id')")
    ).toBe("Cannot read properties of undefined (reading 'id')");
  });
});
