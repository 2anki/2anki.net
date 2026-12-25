import { redactConnectorDeckIds } from './redactConnectorDeckIds';

const OBJECT_ID = '3f0c9a1e-7b2d-4c5e-9f80-1a2b3c4d5e6f';

describe('redactConnectorDeckIds', () => {
  it.each([
    [
      'a path',
      `/api/mcp/decks/${OBJECT_ID}/download`,
      '/api/mcp/decks/<redacted>/download',
    ],
    [
      'a full address with a query',
      `https://2anki.net/api/mcp/decks/${OBJECT_ID}/download?x=1`,
      'https://2anki.net/api/mcp/decks/<redacted>/download?x=1',
    ],
    [
      'an id with no trailing segment',
      `/api/mcp/decks/${OBJECT_ID}`,
      '/api/mcp/decks/<redacted>',
    ],
    [
      'an encoded return address',
      `/login?redirect=%2Fapi%2Fmcp%2Fdecks%2F${OBJECT_ID}%2Fdownload`,
      '/login?redirect=%2Fapi%2Fmcp%2Fdecks%2F<redacted>%2Fdownload',
    ],
    [
      'an access log line',
      `"GET /api/mcp/decks/${OBJECT_ID}/download HTTP/1.1" 302`,
      '"GET /api/mcp/decks/<redacted>/download HTTP/1.1" 302',
    ],
  ])('masks the deck id in %s', (_shape, input, expected) => {
    expect(redactConnectorDeckIds(input)).toBe(expected);
  });

  it('masks every deck id in the text', () => {
    const redacted = redactConnectorDeckIds(
      `/api/mcp/decks/${OBJECT_ID}/download "https://2anki.net/api/mcp/decks/${OBJECT_ID}/download"`
    );

    expect(redacted).not.toContain(OBJECT_ID);
  });

  it.each([
    '/api/upload/jobs/3f0c9a1e/download',
    '/api/mcp/decks/',
    '/api/decks/3f0c9a1e-7b2d-4c5e-9f80-1a2b3c4d5e6f/download',
  ])('leaves %s as it is', (text) => {
    expect(redactConnectorDeckIds(text)).toBe(text);
  });
});

describe('redactConnectorDeckIds on percent-encoded addresses', () => {
  const escapeAtDepth = (hex: string, depth: number): string =>
    `%${'25'.repeat(depth - 1)}${hex}`;

  it.each([1, 2, 3])(
    'masks a deck id nested in a return address at encoding depth %i',
    (depth) => {
      const slash = escapeAtDepth('2F', depth);
      const prefix = `/login?redirect=${slash}api${slash}mcp${slash}decks${slash}`;
      const suffix = `${slash}download${escapeAtDepth('3F', depth)}x${escapeAtDepth('3D', depth)}1`;

      expect(redactConnectorDeckIds(`${prefix}${OBJECT_ID}${suffix}`)).toBe(
        `${prefix}<redacted>${suffix}`
      );
    }
  );

  it.each([
    ['a trailing %', '', '%'],
    ['a trailing %2', '', '%2'],
    ['a trailing %252', '', '%252'],
    ['a leading %2', '%2', ''],
  ])(
    'masks an encoded deck id beside %s that cannot be decoded',
    (_case, before, after) => {
      const prefix = `/login?redirect=${before}%252Fapi%252Fmcp%252Fdecks%252F`;

      expect(redactConnectorDeckIds(`${prefix}${OBJECT_ID}${after}`)).toBe(
        `${prefix}<redacted>`
      );
    }
  );

  it.each([
    `/login?redirect=%252Fapi%252Fdecks%252F${OBJECT_ID}%252Fdownload`,
    '/login?redirect=%252Fapi%252Fmcp%252Fdecks%252F',
    '/login?redirect=%25252Fapi%25252Fupload%25252Fjobs%25252F3f0c',
    '/login?redirect=%252Fapi%252Fmcp%25',
  ])('leaves the encoded value in %s byte for byte', (text) => {
    expect(redactConnectorDeckIds(text)).toBe(text);
  });
});
