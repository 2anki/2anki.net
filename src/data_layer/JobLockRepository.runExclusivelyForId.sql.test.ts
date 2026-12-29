import { vi } from 'vitest';
import knex from 'knex';
import KnexConfig from '../KnexConfig';
import {
  ADVISORY_LOCK_NAMESPACES,
  JobLockRepository,
  MAX_HELD_EXPORT_LOCKS,
  MAX_HELD_SESSION_LOCKS,
  SessionLockSlots,
} from './JobLockRepository';

const TRY_LOCK_SQL = 'select pg_try_advisory_lock($1, $2) as locked';
const UNLOCK_SQL = 'select pg_advisory_unlock($1, $2) as locked';

interface IssuedStatement {
  connection: number;
  sql: string;
  bindings: unknown[];
}

function recordingDatabase(
  lockGranted: boolean,
  unlockFails = false,
  tryLockFails = false
) {
  const database = knex({ client: 'pg' });
  const issued: IssuedStatement[] = [];
  const released: number[] = [];
  const connections: object[] = [];
  let nextConnection = 1;

  Object.assign(database.client, {
    acquireConnection: async () => {
      const connection = nextConnection++;
      const raw = {
        connection,
        query(
          config: { text: string; values: unknown[] },
          callback: (
            err: Error | null,
            response: { command: string; rows: unknown[] }
          ) => void
        ) {
          issued.push({
            connection,
            sql: config.text,
            bindings: config.values,
          });
          const isTryLock = config.text.startsWith(
            'select pg_try_advisory_lock'
          );
          if (isTryLock ? tryLockFails : unlockFails) {
            callback(new Error('connection reset'), {
              command: 'SELECT',
              rows: [],
            });
            return;
          }
          const locked = isTryLock ? lockGranted : true;
          callback(null, { command: 'SELECT', rows: [{ locked }] });
        },
      };
      connections.push(raw);
      return raw;
    },
    releaseConnection: async (raw: { connection: number }) => {
      released.push(raw.connection);
    },
  });

  return { database, issued, released, connections };
}

const NAMESPACE = ADVISORY_LOCK_NAMESPACES.ankifySync;

describe('JobLockRepository.runExclusivelyForId — session lock SQL', () => {
  it('locks, runs the work and unlocks on one connection outside a transaction, then returns it to the pool', async () => {
    const { database, issued, released } = recordingDatabase(true);

    const run = await new JobLockRepository(database).runExclusivelyForId(
      NAMESPACE,
      55,
      async () => 'synced'
    );

    expect(run).toEqual({ acquired: true, value: 'synced' });
    expect(issued).toEqual([
      { connection: 1, sql: TRY_LOCK_SQL, bindings: [NAMESPACE, 55] },
      { connection: 1, sql: UNLOCK_SQL, bindings: [NAMESPACE, 55] },
    ]);
    expect(released).toEqual([1]);
  });

  it('skips the work and returns the connection when another holder has the lock', async () => {
    const { database, issued, released } = recordingDatabase(false);
    const work = vi.fn(async () => 'synced');

    const run = await new JobLockRepository(database).runExclusivelyForId(
      NAMESPACE,
      55,
      work
    );

    expect(run).toEqual({ acquired: false, reason: 'held' });
    expect(work).not.toHaveBeenCalled();
    expect(issued).toEqual([
      { connection: 1, sql: TRY_LOCK_SQL, bindings: [NAMESPACE, 55] },
    ]);
    expect(released).toEqual([1]);
  });

  it('unlocks and returns the connection when the work throws', async () => {
    const { database, issued, released } = recordingDatabase(true);
    const failure = new Error('notion down');

    await expect(
      new JobLockRepository(database).runExclusivelyForId(
        NAMESPACE,
        55,
        async () => {
          throw failure;
        }
      )
    ).rejects.toBe(failure);

    expect(issued.map(({ sql }) => sql)).toEqual([TRY_LOCK_SQL, UNLOCK_SQL]);
    expect(released).toEqual([1]);
  });

  it('drops the connection from the pool when the unlock fails, so Postgres frees the lock, and still returns the result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { database, released, connections } = recordingDatabase(true, true);

    const run = await new JobLockRepository(database).runExclusivelyForId(
      NAMESPACE,
      55,
      async () => 'synced'
    );

    expect(run).toEqual({ acquired: true, value: 'synced' });
    expect(connections[0]).toMatchObject({
      __knex__disposed: 'advisory unlock failed',
    });
    expect(released).toEqual([1]);
    warn.mockRestore();
  });

  it('drops the connection, frees the slot and rethrows when the try-lock query fails', async () => {
    const { database, issued, released, connections } = recordingDatabase(
      true,
      false,
      true
    );
    const slots = new SessionLockSlots(1);
    const repo = new JobLockRepository(database, slots);
    const work = vi.fn(async () => 'synced');

    await expect(
      repo.runExclusivelyForId(NAMESPACE, 55, work)
    ).rejects.toThrow();

    expect(work).not.toHaveBeenCalled();
    expect(issued.map(({ sql }) => sql)).toEqual([TRY_LOCK_SQL]);
    expect(connections[0]).toMatchObject({
      __knex__disposed: 'advisory lock failed',
    });
    expect(released).toEqual([1]);
    expect(slots.tryTake()).toBe(true);
  });

  it('skips without taking a pooled connection once the per-process cap of held locks is reached, and frees the slot when a run ends', async () => {
    const { database, issued, released } = recordingDatabase(true);
    const repo = new JobLockRepository(database, new SessionLockSlots(1));
    let finishFirst: () => void = () => undefined;
    const firstHolding = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });

    const first = repo.runExclusivelyForId(NAMESPACE, 55, async () => {
      await firstHolding;
      return 'first';
    });
    const second = await repo.runExclusivelyForId(
      NAMESPACE,
      56,
      async () => 'second'
    );
    finishFirst();
    const third = await (async () => {
      await first;
      return repo.runExclusivelyForId(NAMESPACE, 57, async () => 'third');
    })();

    expect(second).toEqual({ acquired: false, reason: 'at_capacity' });
    expect(await first).toEqual({ acquired: true, value: 'first' });
    expect(third).toEqual({ acquired: true, value: 'third' });
    expect(issued.map(({ bindings }) => bindings[1])).toEqual([55, 55, 57, 57]);
    expect(released).toEqual([1, 2]);
  });

  it('still lets a sync lock while exports hold every export slot', async () => {
    const { database } = recordingDatabase(true);
    const exports = new JobLockRepository(
      database,
      new SessionLockSlots(MAX_HELD_EXPORT_LOCKS)
    );
    const exportNamespace = ADVISORY_LOCK_NAMESPACES.ankifyReviewExport;
    let finishExports: () => void = () => undefined;
    const exporting = new Promise<void>((resolve) => {
      finishExports = resolve;
    });

    const running = Array.from({ length: MAX_HELD_EXPORT_LOCKS }, (_, owner) =>
      exports.runExclusivelyForId(exportNamespace, owner, () => exporting)
    );
    const refusedExport = await exports.runExclusivelyForId(
      exportNamespace,
      99,
      async () => 'exported'
    );
    const sync = await new JobLockRepository(database).runExclusivelyForId(
      NAMESPACE,
      55,
      async () => 'synced'
    );
    finishExports();
    await Promise.all(running);

    expect(refusedExport).toEqual({ acquired: false, reason: 'at_capacity' });
    expect(sync).toEqual({ acquired: true, value: 'synced' });
  });

  it('frees the slot when the work throws', async () => {
    const { database } = recordingDatabase(true);
    const repo = new JobLockRepository(database, new SessionLockSlots(1));

    await expect(
      repo.runExclusivelyForId(NAMESPACE, 55, async () => {
        throw new Error('notion down');
      })
    ).rejects.toThrow();

    expect(
      await repo.runExclusivelyForId(NAMESPACE, 55, async () => 'next')
    ).toEqual({ acquired: true, value: 'next' });
  });

  it('leaves at least three quarters of the connection pool to requests', () => {
    const poolMax = KnexConfig.pool?.max ?? 0;
    expect(poolMax).toBeGreaterThan(0);
    expect(MAX_HELD_SESSION_LOCKS).toBeLessThanOrEqual(poolMax / 4);
  });

  it('gives the ankify sync lock a namespace no other lock uses', () => {
    const namespaces = Object.values(ADVISORY_LOCK_NAMESPACES);
    expect(new Set(namespaces).size).toBe(namespaces.length);
  });
});
