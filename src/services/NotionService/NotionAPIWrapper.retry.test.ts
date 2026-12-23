import { vi } from 'vitest';

import NotionAPIWrapper from './NotionAPIWrapper';

const PAGE_ID = '11111111-2222-3333-4444-555555555555';

function rateLimitedResponse(retryAfterSeconds: string): Response {
  return new Response(
    JSON.stringify({
      object: 'error',
      status: 429,
      code: 'rate_limited',
      message: 'You have been rate limited. Please try again later.',
    }),
    {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'retry-after': retryAfterSeconds,
      },
    }
  );
}

function okResponse(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function settle<T>(
  promise: Promise<T>
): Promise<PromiseSettledResult<T>> {
  const settled = Promise.allSettled([promise]);
  await vi.advanceTimersByTimeAsync(120_000);
  const [result] = await settled;
  return result;
}

describe('NotionAPIWrapper retry ownership', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retries a rate_limited page read in withRetry, waiting the Retry-After seconds', async () => {
    fetchMock
      .mockResolvedValueOnce(rateLimitedResponse('2'))
      .mockResolvedValueOnce(okResponse({ object: 'page', id: PAGE_ID }));
    const api = new NotionAPIWrapper('test-token', '1');

    const result = await settle(api.getPage(PAGE_ID));

    expect(result).toEqual({
      status: 'fulfilled',
      value: { object: 'page', id: PAGE_ID },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      '[withRetry:pages.retrieve] attempt 1/3 failed (APIResponseError rate_limited, retry-after 2); retrying in 2000ms'
    );
  });

  it('sends one HTTP request per withRetry attempt when Notion keeps rate limiting', async () => {
    fetchMock.mockImplementation(async () => rateLimitedResponse('1'));
    const api = new NotionAPIWrapper('test-token', '1');

    const result = await settle(api.getPage(PAGE_ID));

    expect(result.status).toBe('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not log the rate_limited request failure at warn level', async () => {
    fetchMock.mockImplementation(async () => rateLimitedResponse('1'));
    const api = new NotionAPIWrapper('test-token', '1');

    await settle(api.getPage(PAGE_ID));

    const sdkWarns = warn.mock.calls.filter(
      ([first]: unknown[]) =>
        typeof first === 'string' && first.startsWith('@notionhq')
    );
    expect(sdkWarns).toEqual([]);
  });

  const unwrappedCalls = [
    {
      name: 'deleteBlock',
      call: (api: NotionAPIWrapper): Promise<unknown> =>
        api.deleteBlock(PAGE_ID),
    },
    {
      name: 'createBlock',
      call: (api: NotionAPIWrapper): Promise<unknown> =>
        api.createBlock(PAGE_ID, {
          paragraph: { rich_text: [] },
        }),
    },
    {
      name: 'uploadFile',
      call: (api: NotionAPIWrapper): Promise<unknown> =>
        api.uploadFile('a.png', 'image/png', Buffer.from('png')),
    },
  ];

  it.each(unwrappedCalls)(
    'logs the rate_limited request failure at warn on $name, which withRetry does not wrap',
    async ({ call }) => {
      fetchMock
        .mockResolvedValueOnce(rateLimitedResponse('1'))
        .mockImplementation(async () =>
          okResponse({ object: 'block', id: PAGE_ID })
        );
      const api = new NotionAPIWrapper('test-token', '1');

      await settle(call(api));

      const rateLimitedWarns = warn.mock.calls.filter(
        ([first, second, third]: unknown[]) =>
          first === '@notionhq/client warn:' &&
          second === 'request fail' &&
          (third as { code?: string }).code === 'rate_limited'
      );
      expect(rateLimitedWarns).toHaveLength(1);
    }
  );

  it.each(unwrappedCalls)(
    'keeps the SDK retry on $name, which withRetry does not wrap',
    async ({ call }) => {
      fetchMock
        .mockResolvedValueOnce(rateLimitedResponse('1'))
        .mockImplementation(async () =>
          okResponse({ object: 'block', id: PAGE_ID })
        );
      const api = new NotionAPIWrapper('test-token', '1');

      const result = await settle(call(api));

      expect(result.status).toBe('fulfilled');
      expect(fetchMock.mock.calls[0]?.[0]).toEqual(
        fetchMock.mock.calls[1]?.[0]
      );
    }
  );
});
