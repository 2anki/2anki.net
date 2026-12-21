import { vi } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import { withRetry } from './withRetry';

function rateLimitedWithHeaders(headers: Headers): APIResponseError {
  const err = new Error('api') as unknown as Record<string, unknown>;
  Object.setPrototypeOf(err, APIResponseError.prototype);
  Object.assign(err, {
    code: APIErrorCode.RateLimited,
    status: 429,
    name: 'APIResponseError',
    headers,
  });
  return err as unknown as APIResponseError;
}

describe('withRetry Retry-After on a fetch Headers object', () => {
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'no Retry-After', headers: new Headers({}) },
    {
      name: 'a non-numeric Retry-After',
      headers: new Headers({ 'Retry-After': 'soon' }),
    },
    {
      name: 'an HTTP-date Retry-After',
      headers: new Headers({ 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }),
    },
    {
      name: 'a negative Retry-After',
      headers: new Headers({ 'Retry-After': '-5' }),
    },
    {
      name: 'a zero Retry-After',
      headers: new Headers({ 'Retry-After': '0' }),
    },
  ])('falls back to the exponential backoff on $name', async ({ headers }) => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fn = vi
      .fn()
      .mockRejectedValueOnce(rateLimitedWithHeaders(headers))
      .mockResolvedValueOnce('ok');

    const result = await withRetry(fn, {
      maxAttempts: 3,
      baseDelayMs: 500,
      sleepFn,
    });

    expect(result).toBe('ok');
    expect(sleepFn).toHaveBeenCalledWith(500);
  });

  it('caps a large Retry-After on a Headers object at 30 seconds', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fn = vi
      .fn()
      .mockRejectedValueOnce(
        rateLimitedWithHeaders(new Headers({ 'Retry-After': '999999' }))
      )
      .mockResolvedValueOnce('ok');

    await withRetry(fn, { maxAttempts: 3, baseDelayMs: 500, sleepFn });

    expect(sleepFn).toHaveBeenCalledWith(30_000);
  });
});
