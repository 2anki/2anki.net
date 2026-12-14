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
