import { vi } from 'vitest';

import NotionAPIWrapper from './NotionAPIWrapper';

const PAGE_ID = '11111111-2222-3333-4444-555555555555';

function errorResponse(status: number, code: string): Response {
  return new Response(
    JSON.stringify({ object: 'error', status, code, message: code }),
    { status, headers: { 'content-type': 'application/json' } }
  );
}

async function settle<T>(
  promise: Promise<T>
): Promise<PromiseSettledResult<T>> {
  const settled = Promise.allSettled([promise]);
  await vi.advanceTimersByTimeAsync(120_000);
  const [result] = await settled;
  return result;
}

describe('NotionAPIWrapper non-rate-limit errors with the SDK retry off', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retries a transient 503 in withRetry, one request per attempt', async () => {
    fetchMock.mockImplementation(async () =>
      errorResponse(503, 'service_unavailable')
    );
    const api = new NotionAPIWrapper('test-token', '1');

    const result = await settle(api.getPage(PAGE_ID));

    expect(result.status).toBe('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 400 validation_error', async () => {
    fetchMock.mockImplementation(async () =>
      errorResponse(400, 'validation_error')
    );
    const api = new NotionAPIWrapper('test-token', '1');

    const result = await settle(api.getPage(PAGE_ID));

    expect(result.status).toBe('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
