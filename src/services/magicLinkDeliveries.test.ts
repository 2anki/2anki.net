import { vi, type MockInstance } from 'vitest';
import {
  drainMagicLinkDeliveries,
  MAGIC_LINK_DELIVERY_TIMEOUT_MS,
  MAX_PENDING_MAGIC_LINK_DELIVERIES,
  queueMagicLinkDelivery,
  resetMagicLinkDeliveriesForTesting,
} from './magicLinkDeliveries';

const ADDRESS = 'learner@example.com';

const never = () => new Promise<void>(() => undefined);

const logged = (spy: MockInstance, outcome: string) =>
  spy.mock.calls.filter(
    ([key, fields]) =>
      key === 'password_reset.magic_link' &&
      (fields as { outcome: string }).outcome === outcome
  );

let info: MockInstance;
let warn: MockInstance;
let error: MockInstance;

beforeEach(() => {
  resetMagicLinkDeliveriesForTesting();
  info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetMagicLinkDeliveriesForTesting();
});

describe('queueMagicLinkDelivery', () => {
  it('runs deliveries for one address one after another', async () => {
    const order: string[] = [];
    let releaseFirst = () => undefined as void;
    queueMagicLinkDelivery(ADDRESS, 'login', async () => {
      order.push('first started');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      order.push('first finished');
    });
    queueMagicLinkDelivery(ADDRESS, 'login', async () => {
      order.push('second started');
    });

    await vi.waitFor(() => expect(order).toEqual(['first started']));
    releaseFirst();
    await vi.waitFor(() =>
      expect(order).toEqual([
        'first started',
        'first finished',
        'second started',
      ])
    );
  });

  it('drops a delivery past the pending cap and logs queue_full without the address', async () => {
    const delivered: number[] = [];
    for (let i = 0; i < MAX_PENDING_MAGIC_LINK_DELIVERIES; i += 1) {
      expect(
        queueMagicLinkDelivery(`user${i}@example.com`, 'login', never)
      ).toBe(true);
    }

    const accepted = queueMagicLinkDelivery(
      ADDRESS,
      'password_reset',
      async () => {
        delivered.push(1);
      }
    );

    expect(accepted).toBe(false);
    await Promise.resolve();
    expect(delivered).toEqual([]);
    expect(logged(warn, 'queue_full')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'queue_full', purpose: 'password_reset' },
      ],
    ]);
  });

  it('accepts deliveries again once pending ones settle', async () => {
    const releases: Array<() => void> = [];
    for (let i = 0; i < MAX_PENDING_MAGIC_LINK_DELIVERIES; i += 1) {
      queueMagicLinkDelivery(
        `user${i}@example.com`,
        'login',
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          })
      );
    }
    await vi.waitFor(() =>
      expect(releases).toHaveLength(MAX_PENDING_MAGIC_LINK_DELIVERIES)
    );
    releases[0]();

    await vi.waitFor(() =>
      expect(
        queueMagicLinkDelivery(ADDRESS, 'login', async () => undefined)
      ).toBe(true)
    );
  });

  it('logs a failed delivery with the error class only', async () => {
    queueMagicLinkDelivery(ADDRESS, 'login', async () => {
      throw new TypeError(`could not mail ${ADDRESS} https://2anki.net/x`);
    });

    await vi.waitFor(() =>
      expect(logged(error, 'delivery_failed')).toHaveLength(1)
    );
    expect(logged(error, 'delivery_failed')[0]).toEqual([
      'password_reset.magic_link',
      { outcome: 'delivery_failed', purpose: 'login', error: 'TypeError' },
    ]);
  });

  it('leaves no timer armed when a send throws before returning a promise', async () => {
    vi.useFakeTimers();
    queueMagicLinkDelivery(ADDRESS, 'login', () => {
      throw new TypeError('synchronous failure');
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(logged(error, 'delivery_failed')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'delivery_failed', purpose: 'login', error: 'TypeError' },
      ],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a hung send so the next delivery for the same address still runs', async () => {
    vi.useFakeTimers();
    const second = vi.fn(async () => undefined);
    queueMagicLinkDelivery(ADDRESS, 'login', never);
    queueMagicLinkDelivery(ADDRESS, 'login', second);

    await vi.advanceTimersByTimeAsync(MAGIC_LINK_DELIVERY_TIMEOUT_MS - 1);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(second).toHaveBeenCalledTimes(1);
    expect(logged(error, 'delivery_failed')).toEqual([
      [
        'password_reset.magic_link',
        {
          outcome: 'delivery_failed',
          purpose: 'login',
          error: 'MagicLinkDeliveryTimeoutError',
        },
      ],
    ]);
  });
});

describe('drainMagicLinkDeliveries', () => {
  it('waits for pending deliveries to finish', async () => {
    vi.useFakeTimers();
    let finished = false;
    queueMagicLinkDelivery(ADDRESS, 'login', async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      finished = true;
    });

    const drained = drainMagicLinkDeliveries(1_000);
    await vi.advanceTimersByTimeAsync(10);
    const result = await drained;

    expect(finished).toBe(true);
    expect(result).toEqual({ pending: 1, stillPending: 0 });
    expect(logged(info, 'shutdown_drain')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'shutdown_drain', pending: 1, still_pending: 0 },
      ],
    ]);
  });

  it('stops waiting at the timeout and logs how many were still pending', async () => {
    vi.useFakeTimers();
    queueMagicLinkDelivery(ADDRESS, 'login', never);
    queueMagicLinkDelivery('other@example.com', 'password_reset', never);

    const drained = drainMagicLinkDeliveries(500);
    await vi.advanceTimersByTimeAsync(500);

    expect(await drained).toEqual({ pending: 2, stillPending: 2 });
    expect(logged(warn, 'shutdown_drain')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'shutdown_drain', pending: 2, still_pending: 2 },
      ],
    ]);
    expect(logged(info, 'shutdown_drain')).toEqual([]);
  });

  it('logs nothing when no delivery is pending', async () => {
    expect(await drainMagicLinkDeliveries(500)).toEqual({
      pending: 0,
      stillPending: 0,
    });
    expect(logged(info, 'shutdown_drain')).toEqual([]);
  });
});
