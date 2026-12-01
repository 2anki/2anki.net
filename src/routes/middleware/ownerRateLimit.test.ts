import { vi } from 'vitest';
import { ownerRateLimit } from './ownerRateLimit';

function run(limit: ReturnType<typeof ownerRateLimit>, owner?: number) {
  const json = vi.fn();
  const res = {
    locals: owner == null ? {} : { owner },
    status: vi.fn().mockReturnValue({ json }),
  };
  const next = vi.fn();
  limit({} as never, res as never, next);
  return { next, status: res.status, json };
}

describe('ownerRateLimit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets the first N requests per minute through for an account and 429s the rest', () => {
    const limit = ownerRateLimit(2);
    expect(run(limit, 42).next).toHaveBeenCalled();
    expect(run(limit, 42).next).toHaveBeenCalled();

    const third = run(limit, 42);

    expect(third.next).not.toHaveBeenCalled();
    expect(third.status).toHaveBeenCalledWith(429);
    expect(third.json).toHaveBeenCalledWith({
      message: 'Too many requests. Try again in a minute.',
    });
  });

  it('keeps a separate budget per account, so a shared network does not lock others out', () => {
    const limit = ownerRateLimit(1);
    run(limit, 42);

    expect(run(limit, 7).next).toHaveBeenCalled();
  });

  it('resets after a minute', () => {
    const limit = ownerRateLimit(1);
    run(limit, 42);
    vi.advanceTimersByTime(60 * 1000);

    expect(run(limit, 42).next).toHaveBeenCalled();
  });

  it('leaves a request with no signed-in account to the authentication check', () => {
    const limit = ownerRateLimit(1);
    run(limit);

    expect(run(limit).next).toHaveBeenCalled();
  });
});
