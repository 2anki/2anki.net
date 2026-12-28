import { vi, type Mock } from 'vitest';
import {
  EventsSink,
  EVENTS_FLUSH_THRESHOLD,
  EVENTS_RETRY_BUFFER_CAP,
} from './EventsSink';
import { IEventsRepository, EventRow } from '../../data_layer/EventsRepository';

function makeFakeRepository() {
  const inserted: EventRow[][] = [];
  const repo: IEventsRepository = {
    insertEvents: vi.fn(async (rows) => {
      inserted.push([...rows]);
    }),
    countByName: vi.fn(async () => 0),
    countDistinctUsers: vi.fn(async () => 0),
    countByNameForUser: vi.fn(async () => 0),
    lastEventAt: vi.fn(async () => null),
    groupPaywallShownByVariantAndSurface: vi.fn(async () => []),
    groupPaywallClicksByVariant: vi.fn(async () => []),
    groupUploadFunnel: vi.fn(async () => []),
    groupUploadFunnelByOrigin: vi.fn(async () => []),
    groupConversionFailedByReason: vi.fn(async () => ({
      paywall: 0,
      empty: 0,
      technical: 0,
    })),
  };
  return { repo, inserted };
}

const baseRow: EventRow = {
  name: 'conversion_succeeded',
  user_id: 1,
  anonymous_id: null,
  props: { source: 'upload' },
};

describe('EventsSink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['mcp_tool_called', 'mcp_tool_result'])(
    'stores the server-recorded %s, which only the client ingest drops',
    async (name) => {
      const { repo, inserted } = makeFakeRepository();
      const sink = new EventsSink(repo, { flushThreshold: 1 });
      sink.record({ ...baseRow, name, props: { tool: 'create_deck' } });
      await sink.waitForPendingFlush();
      expect(inserted).toEqual([
        [{ ...baseRow, name, props: { tool: 'create_deck' } }],
      ]);
    }
  );

  it('does not flush when buffer is below threshold', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 3 });
    sink.record(baseRow);
    sink.record(baseRow);
    expect(inserted).toHaveLength(0);
  });

  it('flushes when buffer reaches threshold', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 2 });
    sink.record(baseRow);
    sink.record(baseRow);
    await sink.waitForPendingFlush();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toHaveLength(2);
  });

  it('flushes on timer interval', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, {
      flushThreshold: EVENTS_FLUSH_THRESHOLD,
      flushIntervalMs: 1000,
    });
    sink.start();
    sink.record(baseRow);
    vi.advanceTimersByTime(1001);
    await Promise.resolve();
    sink.stop();
    expect(repo.insertEvents).toHaveBeenCalled();
    expect(inserted[0]).toHaveLength(1);
  });

  it('does not flush on interval when buffer is empty', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushIntervalMs: 500 });
    sink.start();
    vi.advanceTimersByTime(600);
    await Promise.resolve();
    sink.stop();
    expect(repo.insertEvents).not.toHaveBeenCalled();
  });

  it('tolerates repository errors without throwing', async () => {
    const repo: IEventsRepository = {
      insertEvents: vi.fn(async () => {
        throw new Error('db down');
      }),
      countByName: vi.fn(async () => 0),
      countDistinctUsers: vi.fn(async () => 0),
      countByNameForUser: vi.fn(async () => 0),
      lastEventAt: vi.fn(async () => null),
      groupPaywallShownByVariantAndSurface: vi.fn(async () => []),
      groupPaywallClicksByVariant: vi.fn(async () => []),
      groupUploadFunnel: vi.fn(async () => []),
      groupUploadFunnelByOrigin: vi.fn(async () => []),
      groupConversionFailedByReason: vi.fn(async () => ({
        paywall: 0,
        empty: 0,
        technical: 0,
      })),
    };
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    sink.record(baseRow);
    await expect(sink.waitForPendingFlush()).resolves.toBeUndefined();
  });

  it('salvages the rest of a batch when one row violates the user foreign key', async () => {
    const { repo, inserted } = makeFakeRepository();
    const deletedUserId = 999;
    (repo.insertEvents as Mock).mockImplementation(async (rows: EventRow[]) => {
      if (rows.some((row) => row.user_id === deletedUserId)) {
        const error = new Error(
          'violates foreign key constraint "events_user_id_foreign"'
        ) as Error & { code: string };
        error.code = '23503';
        throw error;
      }
      inserted.push([...rows]);
    });
    const sink = new EventsSink(repo, { flushThreshold: 2 });
    sink.record(baseRow);
    sink.record({ ...baseRow, user_id: deletedUserId, anonymous_id: 'anon-7' });
    await sink.waitForPendingFlush();

    const flat = inserted.flat();
    expect(flat).toHaveLength(2);
    expect(flat[0]).toMatchObject({ user_id: 1 });
    expect(flat[1]).toMatchObject({ user_id: null, anonymous_id: 'anon-7' });
  });

  it('still drops the batch on non-foreign-key repository errors', async () => {
    const { repo, inserted } = makeFakeRepository();
    (repo.insertEvents as Mock).mockRejectedValue(new Error('db down'));
    const sink = new EventsSink(repo, { flushThreshold: 2 });
    sink.record(baseRow);
    sink.record({ ...baseRow, name: 'upload_started' });
    await expect(sink.waitForPendingFlush()).resolves.toBeUndefined();
    await sink.flush();

    expect(inserted).toHaveLength(0);
    expect(repo.insertEvents).toHaveBeenCalledTimes(1);
  });

  describe('when the database connection drops mid-flush', () => {
    function connectionError(code: string) {
      return Object.assign(new Error('connect failed'), { code });
    }

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each(['ECONNREFUSED', '57P01'])(
      'keeps the batch after %s and writes it on the next flush',
      async (code) => {
        const { repo, inserted } = makeFakeRepository();
        const fakeInsert = (repo.insertEvents as Mock).getMockImplementation();
        (repo.insertEvents as Mock)
          .mockRejectedValueOnce(connectionError(code))
          .mockImplementation(fakeInsert!);
        const sink = new EventsSink(repo, { flushThreshold: 100 });
        sink.record({ ...baseRow, name: 'conversion_failed' });
        sink.record({ ...baseRow, name: 'checkout_completed' });
        await sink.flush();
        expect(inserted).toEqual([]);

        sink.record(baseRow);
        await sink.flush();

        expect(inserted.flat().map((row) => row.name)).toEqual([
          'conversion_failed',
          'checkout_completed',
          'conversion_succeeded',
        ]);
      }
    );

    it('keeps retrying across several failed flushes until the database is back', async () => {
      const { repo, inserted } = makeFakeRepository();
      const fakeInsert = (repo.insertEvents as Mock).getMockImplementation();
      (repo.insertEvents as Mock)
        .mockRejectedValueOnce(connectionError('ECONNREFUSED'))
        .mockRejectedValueOnce(connectionError('ECONNREFUSED'))
        .mockImplementation(fakeInsert!);
      const sink = new EventsSink(repo, { flushThreshold: 100 });
      sink.record({ ...baseRow, name: 'checkout_completed' });
      await sink.flush();
      await sink.flush();
      await sink.flush();

      expect(inserted.flat().map((row) => row.name)).toEqual([
        'checkout_completed',
      ]);
    });

    it('holds at most EVENTS_RETRY_BUFFER_CAP rows, keeping the oldest', async () => {
      const { repo, inserted } = makeFakeRepository();
      const fakeInsert = (repo.insertEvents as Mock).getMockImplementation();
      (repo.insertEvents as Mock)
        .mockRejectedValueOnce(connectionError('ECONNREFUSED'))
        .mockImplementation(fakeInsert!);
      const sink = new EventsSink(repo, {
        flushThreshold: EVENTS_RETRY_BUFFER_CAP + 10,
      });
      for (let i = 0; i < EVENTS_RETRY_BUFFER_CAP + 5; i++) {
        sink.record({ ...baseRow, props: { seq: i } });
      }
      await sink.flush();
      await sink.flush();

      const landed = inserted.flat();
      expect(landed).toHaveLength(EVENTS_RETRY_BUFFER_CAP);
      expect(landed[0].props).toEqual({ seq: 0 });
      expect(landed[landed.length - 1].props).toEqual({
        seq: EVENTS_RETRY_BUFFER_CAP - 1,
      });
    });

    it('waits for the next interval flush instead of retrying on every record after a connection error', async () => {
      const { repo } = makeFakeRepository();
      (repo.insertEvents as Mock).mockRejectedValue(
        connectionError('ECONNREFUSED')
      );
      const sink = new EventsSink(repo, { flushThreshold: 2 });
      sink.record(baseRow);
      sink.record(baseRow);
      await sink.waitForPendingFlush();
      expect(repo.insertEvents).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 5; i++) {
        sink.record(baseRow);
        await sink.waitForPendingFlush();
      }
      expect(repo.insertEvents).toHaveBeenCalledTimes(1);

      await sink.flush();
      expect(repo.insertEvents).toHaveBeenCalledTimes(2);
    });

    it('lets a shutdown drain finish with one write attempt while the database is down', async () => {
      const { repo } = makeFakeRepository();
      (repo.insertEvents as Mock).mockRejectedValue(
        connectionError('ECONNREFUSED')
      );
      const sink = new EventsSink(repo, { flushThreshold: 100 });
      sink.record(baseRow);

      await expect(sink.drain()).resolves.toBeUndefined();
      expect(repo.insertEvents).toHaveBeenCalledTimes(1);
    });
  });

  it('writes ai_usage_recorded immediately instead of buffering it', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 100 });
    sink.record({ ...baseRow, name: 'ai_usage_recorded' });
    await sink.drain();
    expect(inserted).toHaveLength(1);
    expect(inserted[0][0].name).toBe('ai_usage_recorded');
  });

  it('retries a failed durable insert once', async () => {
    const { repo } = makeFakeRepository();
    (repo.insertEvents as Mock).mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sink = new EventsSink(repo, { flushThreshold: 100 });
    sink.record({ ...baseRow, name: 'ai_usage_recorded' });
    await sink.drain();
    expect(repo.insertEvents).toHaveBeenCalledTimes(2);
  });

  it('hands durable rows to the durable writer, which the drain waits for', async () => {
    const { repo, inserted } = makeFakeRepository();
    const written: EventRow[] = [];
    const sink = new EventsSink(repo, {
      flushThreshold: 100,
      durableWriter: async (row) => {
        await Promise.resolve();
        written.push(row);
      },
    });
    sink.record({ ...baseRow, name: 'ai_usage_recorded' });
    sink.record(baseRow);
    await sink.drain();
    expect(written.map((row) => row.name)).toEqual(['ai_usage_recorded']);
    expect(inserted.flat().map((row) => row.name)).toEqual([
      'conversion_succeeded',
    ]);
  });

  it('retries a failed durable write once through the durable writer', async () => {
    const { repo } = makeFakeRepository();
    const durableWriter = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);
    const sink = new EventsSink(repo, { flushThreshold: 100, durableWriter });
    sink.record({ ...baseRow, name: 'ai_usage_recorded' });
    await sink.drain();
    expect(durableWriter).toHaveBeenCalledTimes(2);
  });

  it('drains buffered funnel events on shutdown', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 100 });
    sink.record(baseRow);
    await sink.drain();
    expect(inserted).toHaveLength(1);
  });

  describe('draining before the DB pool closes', () => {
    const KNEX_ACQUIRE_TIMEOUT_MS = 60_000;
    const CONNECT_LATENCY_MS = 50;

    class PoolDestroyedError extends Error {}
    class AcquireTimeoutError extends Error {}

    function makePoolBackedRepository() {
      const { repo, inserted } = makeFakeRepository();
      const waiting = new Set<(error?: Error) => void>();
      let reachable = true;
      const acquire = () =>
        new Promise<void>((resolve, reject) => {
          const settle = (error?: Error) => {
            if (!waiting.delete(settle)) return;
            if (error == null) resolve();
            else reject(error);
          };
          waiting.add(settle);
          if (reachable) setTimeout(() => settle(), CONNECT_LATENCY_MS);
          setTimeout(
            () => settle(new AcquireTimeoutError()),
            KNEX_ACQUIRE_TIMEOUT_MS
          );
        });
      const pool = {
        goDown: () => {
          reachable = false;
        },
        destroy: vi.fn(async () => {
          for (const settle of [...waiting]) settle(new PoolDestroyedError());
        }),
      };
      (repo.insertEvents as Mock).mockImplementation(
        async (rows: EventRow[]) => {
          await acquire();
          inserted.push([...rows]);
        }
      );
      return { repo, inserted, pool };
    }

    async function drainThenDestroy(
      sink: EventsSink,
      pool: { destroy: () => Promise<void> }
    ) {
      try {
        await sink.drain();
      } finally {
        await pool.destroy();
      }
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('lands events an interval flush was writing when the drain began', async () => {
      const { repo, inserted, pool } = makePoolBackedRepository();
      const sink = new EventsSink(repo, { flushIntervalMs: 1000 });
      sink.start();
      sink.record(baseRow);
      sink.record({ ...baseRow, name: 'upload_started' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(repo.insertEvents).toHaveBeenCalledTimes(1);

      const drained = drainThenDestroy(sink, pool);
      await vi.advanceTimersByTimeAsync(CONNECT_LATENCY_MS);
      await drained;

      expect(inserted.flat().map((row) => row.name)).toEqual([
        'conversion_succeeded',
        'upload_started',
      ]);
      expect(pool.destroy).toHaveBeenCalledTimes(1);
    });

    it('lands events a threshold flush was writing when the drain began', async () => {
      const { repo, inserted, pool } = makePoolBackedRepository();
      const sink = new EventsSink(repo, { flushThreshold: 2 });
      sink.record(baseRow);
      sink.record({ ...baseRow, name: 'upload_started' });
      await vi.advanceTimersByTimeAsync(0);
      expect(repo.insertEvents).toHaveBeenCalledTimes(1);

      const drained = drainThenDestroy(sink, pool);
      await vi.advanceTimersByTimeAsync(CONNECT_LATENCY_MS);
      await drained;

      expect(inserted.flat()).toHaveLength(2);
    });

    it('still closes the pool once the in-flight write times out with the database down', async () => {
      const { repo, inserted, pool } = makePoolBackedRepository();
      pool.goDown();
      const sink = new EventsSink(repo, { flushThreshold: 2 });
      sink.record(baseRow);
      sink.record({ ...baseRow, name: 'upload_started' });

      const drained = drainThenDestroy(sink, pool);
      await vi.advanceTimersByTimeAsync(KNEX_ACQUIRE_TIMEOUT_MS);
      await drained;

      expect(inserted).toHaveLength(0);
      expect(pool.destroy).toHaveBeenCalledTimes(1);
    });
  });

  it('start is idempotent — a second start adds no second timer', () => {
    // This test previously called start twice and stop once with no assertion,
    // so it passed no matter what start() did. A leaked second interval would
    // double every periodic flush; the guard in start() is the thing under test.
    const { repo } = makeFakeRepository();
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

    try {
      const sink = new EventsSink(repo, { flushIntervalMs: 1000 });

      sink.start();
      sink.start();
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      sink.stop();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

      // A second stop must not throw or clear anything it does not own.
      sink.stop();
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });

  describe('signup_origin enrichment', () => {
    it('stamps signup_origin from the resolver onto rows with a user and no origin', async () => {
      const { repo, inserted } = makeFakeRepository();
      const resolver = vi.fn().mockResolvedValue(new Map([[1, '/nclex']]));
      const sink = new EventsSink(repo, {
        flushThreshold: 1,
        signupOriginResolver: resolver,
      });

      sink.record({ ...baseRow, name: 'checkout_completed' });
      await sink.waitForPendingFlush();

      expect(resolver).toHaveBeenCalledWith([1]);
      expect(inserted[0][0].props).toEqual({
        source: 'upload',
        signup_origin: '/nclex',
      });
    });

    it.each([
      ['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
      ['/users/r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ])(
      'stamps only the route prefix when the stored origin %s holds a token',
      async (storedOrigin, expected) => {
        const { repo, inserted } = makeFakeRepository();
        const resolver = vi
          .fn()
          .mockResolvedValue(new Map([[1, storedOrigin]]));
        const sink = new EventsSink(repo, {
          flushThreshold: 1,
          signupOriginResolver: resolver,
        });

        sink.record({ ...baseRow, name: 'checkout_completed' });
        await sink.waitForPendingFlush();

        expect(inserted[0][0].props).toEqual({
          source: 'upload',
          signup_origin: expected,
        });
      }
    );

    it('never overrides an origin the event already carries', async () => {
      const { repo, inserted } = makeFakeRepository();
      const resolver = vi.fn().mockResolvedValue(new Map([[1, '/nclex']]));
      const sink = new EventsSink(repo, {
        flushThreshold: 1,
        signupOriginResolver: resolver,
      });

      sink.record({ ...baseRow, props: { signup_origin: '/mcat' } });
      await sink.waitForPendingFlush();

      expect(resolver).not.toHaveBeenCalled();
      expect(inserted[0][0].props).toEqual({ signup_origin: '/mcat' });
    });

    it('leaves anonymous rows untouched and skips the resolver', async () => {
      const { repo, inserted } = makeFakeRepository();
      const resolver = vi.fn().mockResolvedValue(new Map());
      const sink = new EventsSink(repo, {
        flushThreshold: 1,
        signupOriginResolver: resolver,
      });

      sink.record({ ...baseRow, user_id: null, anonymous_id: 'anon-1' });
      await sink.waitForPendingFlush();

      expect(resolver).not.toHaveBeenCalled();
      expect(inserted[0][0].props).toEqual({ source: 'upload' });
    });

    it('still inserts unenriched rows when the resolver fails', async () => {
      const { repo, inserted } = makeFakeRepository();
      const resolver = vi.fn().mockRejectedValue(new Error('db down'));
      const sink = new EventsSink(repo, {
        flushThreshold: 1,
        signupOriginResolver: resolver,
      });

      sink.record(baseRow);
      await sink.waitForPendingFlush();

      expect(inserted).toHaveLength(1);
      expect(inserted[0][0].props).toEqual({ source: 'upload' });
    });
  });
});
