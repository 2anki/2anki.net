import type { Knex } from 'knex';

/**
 * Central registry so two jobs can never collide on a key. Advisory lock
 * keys are a global namespace per database; allocate new ones here only.
 */
export const JOB_LOCK_KEYS = {
  // 21001: retired (day-three re-engagement email), do not reuse.
  inactivityWarnings: 21002,
  pauseResumeWarnings: 21003,
  inactiveUserDeletions: 21004,
  passEndingEmails: 21005,
  metricTripwire: 21006,
  confirmEmailNotices: 21007,
  aiGiftClaims: 21009,
  aiGiftReminder: 21010,
  confirmEmailFollowUps: 21012,
  weeklyOpsEmail: 21015,
} as const;

/**
 * Namespaces for the two-key form, pg_advisory_xact_lock(namespace, id),
 * which locks one row-like id (a user) inside a namespace. Postgres keeps the
 * two-key and single-key spaces apart, and allocating namespaces from the same
 * numbering as JOB_LOCK_KEYS keeps people from reusing a number by accident.
 */
export const ADVISORY_LOCK_NAMESPACES = {
  userPassGrants: 21008,
  aiUsageSettlement: 21011,
  ankifySync: 21013,
  ankifyClientRestart: 21014,
  ankifyReviewExport: 21016,
  zipPhotoReadsAccount: 21017,
  zipPhotoReadsPass: 21018,
} as const;

export type ExclusiveRun<T> =
  | { acquired: true; value: T }
  | { acquired: false; reason: 'held' | 'at_capacity' };

export const MAX_HELD_SESSION_LOCKS = 4;
export const MAX_HELD_EXPORT_LOCKS = 2;

export class SessionLockSlots {
  private held = 0;

  constructor(private readonly limit: number) {}

  tryTake(): boolean {
    if (this.held >= this.limit) {
      return false;
    }
    this.held += 1;
    return true;
  }

  give(): void {
    this.held = Math.max(0, this.held - 1);
  }
}

const processSessionLockSlots = new SessionLockSlots(MAX_HELD_SESSION_LOCKS);

export interface IJobLockRepository {
  runExclusively(lockKey: number, fn: () => Promise<void>): Promise<boolean>;
}

const TRY_SESSION_LOCK = 'pg_try_advisory_lock(?, ?) as locked';
const RELEASE_SESSION_LOCK = 'pg_advisory_unlock(?, ?) as locked';

/**
 * Cross-instance mutual exclusion for background batch jobs. During a
 * blue-green deploy both pm2 colors boot the same schedulers; a
 * transaction-scoped Postgres advisory lock (released automatically at
 * commit/rollback, so a crashed holder can never leak it) makes sure only
 * one color executes a batch. Returns false when the lock is held elsewhere
 * and the batch was skipped.
 */
export class JobLockRepository implements IJobLockRepository {
  constructor(
    private readonly database: Knex,
    private readonly sessionLockSlots: SessionLockSlots = processSessionLockSlots
  ) {}

  async runExclusively(
    lockKey: number,
    fn: () => Promise<void>
  ): Promise<boolean> {
    return this.database.transaction(async (trx) => {
      const result = await trx.raw(
        'select pg_try_advisory_xact_lock(?) as locked',
        [lockKey]
      );
      const locked = result?.rows?.[0]?.locked === true;
      if (!locked) {
        return false;
      }
      await fn();
      return true;
    });
  }

  async runExclusivelyForId<T>(
    namespace: number,
    id: number,
    fn: () => Promise<T>
  ): Promise<ExclusiveRun<T>> {
    if (!this.sessionLockSlots.tryTake()) {
      return { acquired: false, reason: 'at_capacity' };
    }
    try {
      return await this.runHoldingSlot(namespace, id, fn);
    } finally {
      this.sessionLockSlots.give();
    }
  }

  private async runHoldingSlot<T>(
    namespace: number,
    id: number,
    fn: () => Promise<T>
  ): Promise<ExclusiveRun<T>> {
    const connection: object = await this.database.client.acquireConnection();
    try {
      const locked = await this.sessionLock(
        connection,
        TRY_SESSION_LOCK,
        namespace,
        id
      ).catch((error: unknown) => {
        Object.assign(connection, { __knex__disposed: 'advisory lock failed' });
        throw error;
      });
      if (!locked) {
        return { acquired: false, reason: 'held' };
      }
      try {
        return { acquired: true, value: await fn() };
      } finally {
        await this.releaseSessionLock(connection, namespace, id);
      }
    } finally {
      await this.database.client.releaseConnection(connection);
    }
  }

  private async releaseSessionLock(
    connection: object,
    namespace: number,
    id: number
  ): Promise<void> {
    const released = await this.sessionLock(
      connection,
      RELEASE_SESSION_LOCK,
      namespace,
      id
    ).catch(() => false);
    if (released) {
      return;
    }
    Object.assign(connection, { __knex__disposed: 'advisory unlock failed' });
    console.warn(
      `[job-lock] could not release advisory lock ${namespace}/${id}; dropping its connection so Postgres frees the lock`
    );
  }

  private async sessionLock(
    connection: object,
    sql: string,
    namespace: number,
    id: number
  ): Promise<boolean> {
    const rows: Array<{ locked?: unknown }> = await this.database
      .select(this.database.raw(sql, [namespace, id]))
      .connection(connection);
    return rows[0]?.locked === true;
  }
}
