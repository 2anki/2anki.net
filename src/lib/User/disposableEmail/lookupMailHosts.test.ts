import { vi } from 'vitest';

import { lookupMailHosts, MX_LOOKUP_TIMEOUT_MS } from './lookupMailHosts';

afterEach(() => {
  vi.useRealTimers();
});

describe('lookupMailHosts', () => {
  it('returns the exchange of every MX record', async () => {
    const resolveMx = vi.fn(async () => [
      { exchange: 'mx1.example.net', priority: 10 },
      { exchange: 'mx2.example.net', priority: 20 },
    ]);

    await expect(lookupMailHosts('example.org', resolveMx)).resolves.toEqual([
      'mx1.example.net',
      'mx2.example.net',
    ]);
    expect(resolveMx).toHaveBeenCalledWith('example.org');
  });

  it('returns no hosts when the lookup fails', async () => {
    const resolveMx = vi.fn(async () => {
      throw Object.assign(new Error('queryMx ENOTFOUND'), {
        code: 'ENOTFOUND',
      });
    });

    await expect(lookupMailHosts('gone.example', resolveMx)).resolves.toEqual(
      []
    );
  });

  it('gives up after the timeout and returns no hosts', async () => {
    vi.useFakeTimers();
    const resolveMx = vi.fn(() => new Promise<never>(() => undefined));

    const pending = lookupMailHosts('slow.example', resolveMx);
    await vi.advanceTimersByTimeAsync(MX_LOOKUP_TIMEOUT_MS);

    await expect(pending).resolves.toEqual([]);
  });

  it('returns no hosts and leaves no timer when the resolver throws at once', async () => {
    vi.useFakeTimers();
    const resolveMx = vi.fn(() => {
      throw new Error('resolver unavailable');
    });

    await expect(lookupMailHosts('broken.example', resolveMx)).resolves.toEqual(
      []
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
