import { vi } from 'vitest';
import {
  APIErrorCode,
  APIResponseError,
  RequestTimeoutError,
  UnknownHTTPResponseError,
} from '@notionhq/client';
import { withRetry } from './withRetry';

function makeApiError(
  code: APIErrorCode,
  status = 500,
  headers: Record<string, string> = {}
): APIResponseError {
  const err = new Error('api') as any;
  Object.setPrototypeOf(err, APIResponseError.prototype);
  err.code = code;
  err.status = status;
  err.name = 'APIResponseError';
  err.headers = headers;
  return err as APIResponseError;
}

function makeUnknownHttpError(status: number): UnknownHTTPResponseError {
  const err = new Error('unknown http') as any;
  Object.setPrototypeOf(err, UnknownHTTPResponseError.prototype);
  err.code = 'notionhq_client_response_error';
  err.status = status;
  err.name = 'UnknownHTTPResponseError';
  err.headers = {};
  return err as UnknownHTTPResponseError;
}

function makeRequestTimeoutError(): RequestTimeoutError {
  const err = new Error('request to Notion API timed out') as any;
  Object.setPrototypeOf(err, RequestTimeoutError.prototype);
  err.code = 'notionhq_client_request_timeout';
  err.name = 'RequestTimeoutError';
  return err as RequestTimeoutError;
}

describe('withRetry', () => {
  it('returns the result when the operation succeeds on the first try', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on rate_limited and eventually succeeds', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(APIErrorCode.RateLimited, 429))
      .mockResolvedValueOnce('ok');
    const result = await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries on internal_server_error', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(
        makeApiError(APIErrorCode.InternalServerError, 500)
      )
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries on network errors (no response)', async () => {
    const networkError: any = new Error('ECONNRESET');
    networkError.code = 'ECONNRESET';
    const fn = vi
      .fn()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries when the retryable code hides in error.cause (undici fetch failed)', async () => {
    // Node's native fetch wraps undici connect timeouts as a generic
    // TypeError('fetch failed') with the real code on `cause`.
    const fetchFailed = new TypeError('fetch failed') as TypeError & {
      cause?: unknown;
    };
    fetchFailed.cause = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const fn = vi
      .fn()
      .mockRejectedValueOnce(fetchFailed)
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not retry when neither the error nor its cause is retryable', async () => {
    const fetchFailed = new TypeError('fetch failed') as TypeError & {
      cause?: unknown;
    };
    fetchFailed.cause = Object.assign(new Error('certificate error'), {
      code: 'CERT_HAS_EXPIRED',
    });
    const fn = vi.fn().mockRejectedValue(fetchFailed);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(fetchFailed);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on a 502 bad gateway (UnknownHTTPResponseError)', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeUnknownHttpError(502))
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries on a 504 gateway timeout (UnknownHTTPResponseError)', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeUnknownHttpError(504))
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it.each([520, 522, 524])(
    'retries a Cloudflare %i in front of Notion',
    async (status) => {
      const fn = vi
        .fn()
        .mockRejectedValueOnce(makeUnknownHttpError(status))
        .mockResolvedValueOnce('ok');
      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
      expect(fn).toHaveBeenCalledTimes(2);
    }
  );

  it('does NOT retry a 4xx UnknownHTTPResponseError', async () => {
    const err = makeUnknownHttpError(400);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries an axios 503 response and eventually succeeds', async () => {
    const axiosError = Object.assign(
      new Error('Request failed with status code 503'),
      { isAxiosError: true, response: { status: 503 } }
    );
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError)
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('retries an axios error with no response (transport failure)', async () => {
    const axiosError = Object.assign(new Error('socket hang up'), {
      isAxiosError: true,
      code: 'ERR_NETWORK',
    });
    const fn = vi
      .fn()
      .mockRejectedValueOnce(axiosError)
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry an axios 4xx response (consumed/invalid auth code)', async () => {
    const axiosError = Object.assign(
      new Error('Request failed with status code 400'),
      {
        isAxiosError: true,
        response: { status: 400, data: { error: 'invalid_grant' } },
      }
    );
    const fn = vi.fn().mockRejectedValue(axiosError);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(axiosError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries on a Notion client RequestTimeoutError', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeRequestTimeoutError())
      .mockResolvedValueOnce('ok');
    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on unauthorized', async () => {
    const err = makeApiError(APIErrorCode.Unauthorized, 401);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on object_not_found', async () => {
    const err = makeApiError(APIErrorCode.ObjectNotFound, 404);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on validation_error', async () => {
    const err = makeApiError(APIErrorCode.ValidationError, 400);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxAttempts retryable failures and throws the last error', async () => {
    const err = makeApiError(APIErrorCode.InternalServerError, 500);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(
      withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  describe('Retry-After header', () => {
    it('waits the Retry-After integer seconds when header is present on 429', async () => {
      const sleepFn = vi.fn().mockResolvedValue(undefined);
      const err = makeApiError(APIErrorCode.RateLimited, 429, {
        'retry-after': '7',
      });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');

      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1000, sleepFn });

      expect(sleepFn).toHaveBeenCalledWith(7000);
    });

    it('reads Retry-After from the Headers object a fetch response carries', async () => {
      const sleepFn = vi.fn().mockResolvedValue(undefined);
      const err = makeApiError(APIErrorCode.RateLimited, 429);
      Object.assign(err, { headers: new Headers({ 'Retry-After': '4' }) });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');

      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1000, sleepFn });

      expect(sleepFn).toHaveBeenCalledWith(4000);
    });

    it('waits the Retry-After seconds on a 429 without a Notion error body', async () => {
      const sleepFn = vi.fn().mockResolvedValue(undefined);
      const err = makeUnknownHttpError(429);
      Object.assign(err, { headers: new Headers({ 'Retry-After': '12' }) });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');

      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1000, sleepFn });

      expect(sleepFn).toHaveBeenCalledWith(12000);
    });

    it('falls through to exponential backoff when Retry-After header is missing', async () => {
      const sleepFn = vi.fn().mockResolvedValue(undefined);
      const err = makeApiError(APIErrorCode.RateLimited, 429);
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');

      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 100, sleepFn });

      const delayUsed = (sleepFn.mock.calls[0] as [number])[0];
      expect(delayUsed).toBeGreaterThanOrEqual(50);
      expect(delayUsed).toBeLessThanOrEqual(300);
    });

    it('clamps Retry-After values above 30s to 30s', async () => {
      const sleepFn = vi.fn().mockResolvedValue(undefined);
      const err = makeApiError(APIErrorCode.RateLimited, 429, {
        'retry-after': '120',
      });
      const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');

      await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1000, sleepFn });

      expect(sleepFn).toHaveBeenCalledWith(30000);
    });
  });
});
