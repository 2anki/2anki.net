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

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => rateLimitedResponse());
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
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
});
