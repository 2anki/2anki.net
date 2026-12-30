import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildDeckSelection, selectionDownloadUrl } from './buildDeckSelection';

function answer(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('buildDeckSelection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts the keys and format to the selection route', async () => {
    const fetchMock = answer(200, {
      token: 'tok',
      filename: '2anki-2-decks.zip',
      included: [],
      missing: [],
      bytes: 2,
    });

    await buildDeckSelection(['a.apkg', 'b.apkg'], 'zip');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/download/selection',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ keys: ['a.apkg', 'b.apkg'], format: 'zip' }),
      })
    );
  });

  it('returns the token with the decks that made it and the ones that did not', async () => {
    answer(200, {
      token: 'tok',
      filename: '2anki-3-decks.apkg',
      included: [
        { key: 'a.apkg', name: 'Biology' },
        { key: 'b.apkg', name: 'Chemistry' },
      ],
      missing: [{ key: 'c.apkg', name: 'Pharmacology', reason: 'missing' }],
      bytes: 9,
    });

    expect(
      await buildDeckSelection(['a.apkg', 'b.apkg', 'c.apkg'], 'merged')
    ).toEqual({
      kind: 'ready',
      token: 'tok',
      included: [
        { key: 'a.apkg', name: 'Biology' },
        { key: 'b.apkg', name: 'Chemistry' },
      ],
      missing: [{ key: 'c.apkg', name: 'Pharmacology', reason: 'missing' }],
    });
  });

  it('drops a missing entry whose shape it does not know', async () => {
    answer(422, {
      code: 'nothing_to_download',
      missing: [
        { key: 'a.apkg', name: 'Biology', reason: 'unreadable' },
        { key: 'b.apkg', name: 'Other', reason: 'deleted' },
        'c.apkg',
      ],
    });

    expect(await buildDeckSelection(['a.apkg', 'b.apkg'], 'merged')).toEqual({
      kind: 'nothing_to_download',
      missing: [{ key: 'a.apkg', name: 'Biology', reason: 'unreadable' }],
    });
  });

  it('carries the selection size and the limit on a 413', async () => {
    answer(413, { code: 'too_large', limitBytes: 500, bytes: 620 });

    expect(await buildDeckSelection(['a.apkg'], 'zip')).toEqual({
      kind: 'too_large',
      limitBytes: 500,
      bytes: 620,
    });
  });

  it.each([
    [404, 'not_found'],
    [409, 'already_building'],
    [503, 'busy'],
    [429, 'busy'],
    [500, 'error'],
    [400, 'error'],
  ])('maps a %s to %s', async (status, kind) => {
    answer(status, { code: 'whatever' });

    expect(await buildDeckSelection(['a.apkg'], 'zip')).toEqual({ kind });
  });

  it('sends a signed-out session to the login page', async () => {
    answer(401, { message: 'Unauthorized' });
    const location = { pathname: '/downloads', href: '/downloads' };
    vi.stubGlobal('location', location);

    expect(await buildDeckSelection(['a.apkg'], 'zip')).toEqual({
      kind: 'error',
    });
    expect(location.href).toBe('/login');
  });

  it('reports an error when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));

    expect(await buildDeckSelection(['a.apkg'], 'zip')).toEqual({
      kind: 'error',
    });
  });

  it('reports an error when a 200 carries no token', async () => {
    answer(200, { included: [] });

    expect(await buildDeckSelection(['a.apkg'], 'zip')).toEqual({
      kind: 'error',
    });
  });
});

describe('selectionDownloadUrl', () => {
  it('points at the one-time download for the token', () => {
    expect(selectionDownloadUrl('a b')).toBe('/api/download/selection/a%20b');
  });
});
