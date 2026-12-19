import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApkgPreviewBatch } from './getApkgPreview';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('getApkgPreviewBatch', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ cards: [], nextCursor: null, total: 0 }))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function requestedUrl(): string {
    return vi.mocked(globalThis.fetch).mock.calls[0][0] as string;
  }

  it('asks for 100 cards a page, the most the server returns', async () => {
    await getApkgPreviewBatch('deck.apkg', null);

    expect(requestedUrl()).toBe('/api/apkg/deck.apkg/cards?page_size=100');
  });

  it('passes the cursor, an explicit page size and the deck filter', async () => {
    await getApkgPreviewBatch('deck.apkg', 40, { pageSize: 25, deckId: 7 });

    expect(requestedUrl()).toBe(
      '/api/apkg/deck.apkg/cards?cursor=40&page_size=25&deck_id=7'
    );
  });
});
