import { vi } from 'vitest';
import {
  APIErrorCode,
  APIResponseError,
  RequestTimeoutError,
  UnknownHTTPResponseError,
} from '@notionhq/client';
import { withRetry } from './withRetry';
import { NotionTokenCooldowns } from './notionTokenCooldown';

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

  describe('retry outcome log', () => {
    let warn: ReturnType<typeof vi.spyOn>;
    let info: ReturnType<typeof vi.spyOn>;
    const sleepFn = () => Promise.resolve();

    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function rateLimitedAfter(seconds: string): APIResponseError {
      return makeApiError(APIErrorCode.RateLimited, 429, {
        'retry-after': seconds,
      });
    }

    it('logs the Retry-After Notion sent and the attempt that recovered', async () => {
      const fn = vi
        .fn()
        .mockRejectedValueOnce(rateLimitedAfter('60'))
        .mockResolvedValueOnce('ok');

      await withRetry(fn, {
        rateLimitMaxAttempts: 5,
        retryAfterMaxMs: 60_000,
        label: 'blocks.children.list',
        logPrefix: '[conversion] job=42 request=r1',
        sleepFn,
      });

      expect(warn).toHaveBeenCalledWith(
        '[conversion] job=42 request=r1 [withRetry:blocks.children.list] attempt 1/5 failed (APIResponseError rate_limited, retry-after 60); retrying in 60000ms'
      );
      expect(info).toHaveBeenCalledWith(
        '[conversion] job=42 request=r1 [withRetry:blocks.children.list] recovered on attempt 2/5'
      );
    });

    it('logs exhausted with the last Retry-After when every attempt is refused', async () => {
      const fn = vi.fn().mockRejectedValue(rateLimitedAfter('45'));

      await expect(
        withRetry(fn, { label: 'blocks.children.list', sleepFn })
      ).rejects.toMatchObject({ code: APIErrorCode.RateLimited });

      expect(warn).toHaveBeenLastCalledWith(
        '[withRetry:blocks.children.list] exhausted 3/3 (APIResponseError rate_limited, retry-after 45)'
      );
      expect(info).not.toHaveBeenCalled();
    });

    it('logs only the status for an exhausted sign-in token exchange, never the request body', async () => {
      const axiosError = Object.assign(
        new Error('Request failed with status code 503'),
        {
          isAxiosError: true,
          config: { data: 'client_secret=not-for-logs' },
          response: { status: 503 },
        }
      );
      const fn = vi.fn().mockRejectedValue(axiosError);

      await expect(
        withRetry(fn, { label: 'google:token', sleepFn })
      ).rejects.toBe(axiosError);

      expect(warn).toHaveBeenLastCalledWith(
        '[withRetry:google:token] exhausted 3/3 (status 503)'
      );
    });

    it('logs no outcome when the first attempt succeeds', async () => {
      await withRetry(() => Promise.resolve('ok'), { label: 'x', sleepFn });

      expect(info).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('logs no exhausted line for an error it never retries', async () => {
      const fn = vi
        .fn()
        .mockRejectedValue(makeApiError(APIErrorCode.ObjectNotFound, 404));

      await expect(
        withRetry(fn, { label: 'x', sleepFn })
      ).rejects.toMatchObject({ code: APIErrorCode.ObjectNotFound });

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('shared token cooldown', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    async function callAfterFailure(error: unknown) {
      const cooldowns = new NotionTokenCooldowns();
      const cooldown = cooldowns.forToken('token');
      const failing = withRetry(
        vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('ok'),
        { cooldown, baseDelayMs: 1 }
      );
      await vi.advanceTimersByTimeAsync(5);
      const start = Date.now();
      let laterSentAt = -1;
      const later = withRetry(
        async () => {
          laterSentAt = Date.now();
          return 'later';
        },
        { cooldown, cooldownMaxWaitMs: 60_000 }
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([failing, later]);
      return laterSentAt - start;
    }

    it('holds the next call on the token until the Retry-After of a 429', async () => {
      const waited = await callAfterFailure(
        makeApiError(APIErrorCode.RateLimited, 429, { 'retry-after': '20' })
      );

      expect(waited).toBe(20_000 - 5);
    });

    it.each([
      [
        'a 429 without Retry-After',
        makeApiError(APIErrorCode.RateLimited, 429),
      ],
      [
        'a 503 with Retry-After',
        makeApiError(APIErrorCode.ServiceUnavailable, 503, {
          'retry-after': '20',
        }),
      ],
    ])('does not hold the token for %s', async (_label, error) => {
      expect(await callAfterFailure(error)).toBe(0);
    });

    it('holds the token when the last allowed attempt hits a 429', async () => {
      const cooldowns = new NotionTokenCooldowns();
      const cooldown = cooldowns.forToken('token');
      const failing = withRetry(
        vi
          .fn()
          .mockRejectedValue(
            makeApiError(APIErrorCode.RateLimited, 429, { 'retry-after': '20' })
          ),
        { cooldown, maxAttempts: 1 }
      );
      await expect(failing).rejects.toBeInstanceOf(APIResponseError);
      const start = Date.now();
      let laterSentAt = -1;
      const later = withRetry(
        async () => {
          laterSentAt = Date.now();
          return 'later';
        },
        { cooldown, cooldownMaxWaitMs: 60_000 }
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await later;

      expect(laterSentAt - start).toBe(20_000);
    });

    it('waits at most 5 seconds for a held token by default, then sends', async () => {
      const cooldowns = new NotionTokenCooldowns();
      const cooldown = cooldowns.forToken('token');
      cooldown.holdFor(60_000, '[withRetry:test]');
      const start = Date.now();
      let sentAt = -1;
      const call = withRetry(
        async () => {
          sentAt = Date.now();
          return 'ok';
        },
        { cooldown }
      );
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await call).toBe('ok');
      expect(sentAt - start).toBe(5_000);
    });

    it('spends one cooldown budget across all attempts of a call', async () => {
      const cooldowns = new NotionTokenCooldowns();
      const cooldown = cooldowns.forToken('token');
      cooldown.holdFor(3_000, '[withRetry:test]');
      const sentAt: number[] = [];
      const start = Date.now();
      const call = withRetry(
        async () => {
          sentAt.push(Date.now() - start);
          if (sentAt.length === 1) {
            throw makeApiError(APIErrorCode.RateLimited, 429, {
              'retry-after': '1',
            });
          }
          return 'ok';
        },
        { cooldown, cooldownMaxWaitMs: 4_000 }
      );
      cooldown.holdFor(30_000, '[withRetry:test]');
      await vi.advanceTimersByTimeAsync(120_000);

      expect(await call).toBe('ok');
      expect(sentAt).toEqual([4_000, 5_000]);
    });

    it('sends the heartbeat before waiting on a held token', async () => {
      const cooldowns = new NotionTokenCooldowns();
      const cooldown = cooldowns.forToken('token');
      cooldown.holdFor(2_000, '[withRetry:test]');
      const beforeWait = vi.fn().mockResolvedValue(undefined);
      const call = withRetry(async () => 'ok', { cooldown, beforeWait });
      await vi.advanceTimersByTimeAsync(5_000);
      await call;

      expect(beforeWait).toHaveBeenCalledTimes(1);
    });
  });
});
