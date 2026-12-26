import { afterEach, describe, expect, it, vi } from 'vitest';

import { Backend } from './Backend';

describe('Backend.syncAnkifyToAnkiWeb', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts JSON to the same-origin API, which the server origin check admits', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await new Backend().syncAnkifyToAnkiWeb();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/ankify/sync-to-ankiweb');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it('throws the server message when the sync is refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('{"message":"Forbidden"}', { status: 403 })
        )
    );

    await expect(new Backend().syncAnkifyToAnkiWeb()).rejects.toThrow(
      'Forbidden'
    );
  });
});
