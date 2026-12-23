import { vi } from 'vitest';

import { notionBlockChildrenFetcherFactory } from './notionBlockChildrenFetcher';

function rateLimitedResponse(): Response {
  return new Response(
    JSON.stringify({
      object: 'error',
      status: 429,
      code: 'rate_limited',
      message: 'You have been rate limited. Please try again later.',
    }),
    {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '1' },
    }
  );
}

describe('notionBlockChildrenFetcherFactory retry ownership', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let debug: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => rateLimitedResponse());
    vi.stubGlobal('fetch', fetchMock);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends one HTTP request per withRetry attempt when Notion keeps rate limiting', async () => {
    const fetchChildren = notionBlockChildrenFetcherFactory('token');

    const settled = Promise.allSettled([fetchChildren('block-1')]);
    await vi.advanceTimersByTimeAsync(120_000);
    const [result] = await settled;

    expect(result.status).toBe('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('logs the sync fetch as exhausted with the Retry-After Notion sent', async () => {
    const fetchChildren = notionBlockChildrenFetcherFactory('token');

    const settled = Promise.allSettled([fetchChildren('block-1')]);
    await vi.advanceTimersByTimeAsync(120_000);
    await settled;

    expect(warn).toHaveBeenCalledWith(
      '[withRetry:ankify:blocks.children.list] exhausted 3/3 (APIResponseError rate_limited, retry-after 1)'
    );
  });

  it('logs the rate_limited request failure at debug, since withRetry warns per retry', async () => {
    const fetchChildren = notionBlockChildrenFetcherFactory('token');

    const settled = Promise.allSettled([fetchChildren('block-1')]);
    await vi.advanceTimersByTimeAsync(120_000);
    await settled;

    const sdkWarns = warn.mock.calls.filter(
      ([first]: unknown[]) =>
        typeof first === 'string' && first.startsWith('@notionhq')
    );
    expect(sdkWarns).toEqual([]);
    expect(debug).toHaveBeenCalledWith(
      '@notionhq/client debug:',
      'request fail',
      expect.objectContaining({ code: 'rate_limited' })
    );
  });
});
