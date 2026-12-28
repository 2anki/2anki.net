import { IEventsRepository, EventRow } from '../../data_layer/EventsRepository';
import { isConnectionClassError } from '../../lib/storage/jobs/helpers/persistJobFailureWithRetry';
import { withoutBearerSegment } from '../../lib/attribution/withoutBearerSegment';

export const EVENTS_FLUSH_THRESHOLD = 100;
export const EVENTS_FLUSH_INTERVAL_MS = 5000;
// A Postgres restart is a few seconds of refused connections. Rows from a
// batch that hit one wait for the next flush instead of being dropped, up to
// this many (enforced when a failed batch is put back) so a long outage cannot
// grow the heap without bound. Until the next interval flush, a full buffer
// does not start a threshold flush, so an outage costs one attempt per tick.
export const EVENTS_RETRY_BUFFER_CAP = 1000;

// Looks up users.signup_origin for a batch of user ids. Wired at the instance
// level so server-emitted funnel events (Stripe webhook checkout_completed,
// worker paywall_shown) attribute to a landing page instead of the null
// bucket (#4051) — browser events already carry the origin from the
// first_touch cookie and are left untouched.
export type SignupOriginResolver = (
  userIds: number[]
) => Promise<Map<number, string | null>>;

function isForeignKeyViolation(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Error & { code?: string }).code === '23503'
  );
}

// The paywall reads this ledger to enforce credit balances, so its rows must
// not sit in the 5-second buffer where a crash or deploy drops them. They are
// written immediately with one retry instead of buffered.
const DURABLE_EVENT_NAMES = new Set(['ai_usage_recorded']);

export class EventsSink {
  private buffer: EventRow[] = [];

  private intervalHandle: NodeJS.Timeout | null = null;

  private pendingFlush: Promise<void> | null = null;

  private waitingForInterval = false;

  private readonly pendingDurable = new Set<Promise<void>>();

  private readonly inFlightFlushes = new Set<Promise<void>>();

  constructor(
    private readonly repository: IEventsRepository,
    private readonly options: {
      flushThreshold?: number;
      flushIntervalMs?: number;
      signupOriginResolver?: SignupOriginResolver;
      // Writes a durable row in place of a plain insert: the usage ledger
      // splits a charge onto bought credits as it settles.
      durableWriter?: (row: EventRow) => Promise<void>;
    } = {}
  ) {}

  start() {
    if (this.intervalHandle != null) return;
    const interval = this.options.flushIntervalMs ?? EVENTS_FLUSH_INTERVAL_MS;
    this.intervalHandle = setInterval(() => {
      void this.flush();
    }, interval);
    this.intervalHandle.unref();
  }

  stop() {
    if (this.intervalHandle != null) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  record(row: EventRow) {
    if (DURABLE_EVENT_NAMES.has(row.name)) {
      const durable = this.recordDurable(row).finally(() =>
        this.pendingDurable.delete(durable)
      );
      this.pendingDurable.add(durable);
      return;
    }
    this.buffer.push(row);
    this.maybeFlush();
  }

  private writeDurable(row: EventRow): Promise<void> {
    return this.options.durableWriter == null
      ? this.repository.insertEvents([row])
      : this.options.durableWriter(row);
  }

  private async recordDurable(row: EventRow): Promise<void> {
    try {
      await this.writeDurable(row);
    } catch {
      try {
        await this.writeDurable(row);
      } catch (retryError) {
        console.error(
          `[events] durable insert of "${row.name}" failed after retry:`,
          retryError
        );
      }
    }
  }

  // Settle in-flight durable writes without stopping the sink — a worker thread
  // awaits this before its task resolves so a usage row lands before the thread
  // goes idle or is torn down on pool drain.
  async flushDurable(): Promise<void> {
    await Promise.allSettled(this.pendingDurable);
  }

  // Stop the timer and settle everything in flight so a shutdown drain does not
  // lose the buffered funnel events, a batch an earlier interval or threshold
  // flush is still writing, or an in-flight durable usage write. The caller
  // destroys the DB pool next, which aborts any write still waiting on it.
  async drain(): Promise<void> {
    this.stop();
    await this.flush();
    await Promise.allSettled([...this.inFlightFlushes]);
    await this.flushDurable();
  }

  flush(): Promise<void> {
    this.waitingForInterval = false;
    const flushing = this.writeBuffered().finally(() =>
      this.inFlightFlushes.delete(flushing)
    );
    this.inFlightFlushes.add(flushing);
    return flushing;
  }

  private async writeBuffered(): Promise<void> {
    const rows = this.buffer;
    this.buffer = [];
    if (rows.length === 0) return;
    await this.enrichSignupOrigins(rows);
    await this.repository.insertEvents(rows).catch(async (error) => {
      if (isForeignKeyViolation(error)) {
        await this.salvageRows(rows);
        return;
      }
      if (isConnectionClassError(error)) {
        this.requeue(rows, error);
        return;
      }
      console.error(`[events] dropping ${rows.length} event(s):`, error);
    });
  }

  private requeue(rows: EventRow[], error: unknown) {
    this.waitingForInterval = true;
    const combined = [...rows, ...this.buffer];
    this.buffer = combined.slice(0, EVENTS_RETRY_BUFFER_CAP);
    const overflow = combined.length - this.buffer.length;
    const code = (error as { code?: string }).code;
    console.warn(
      `[events] insert hit ${code}; keeping ${this.buffer.length} event(s) for the next flush`
    );
    if (overflow > 0) {
      console.error(
        `[events] dropping ${overflow} event(s): retry buffer is full`
      );
    }
  }

  // A row whose user was deleted between record() and flush() fails the whole
  // batch insert; re-inserting it anonymously keeps the funnel count while the
  // other rows land untouched.
  private async salvageRows(rows: EventRow[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.repository.insertEvents([row]);
      } catch (rowError) {
        if (!isForeignKeyViolation(rowError)) {
          console.error('[events] dropping 1 event:', rowError);
          continue;
        }
        await this.repository
          .insertEvents([{ ...row, user_id: null }])
          .catch((anonError) => {
            console.error('[events] dropping 1 event:', anonError);
          });
      }
    }
  }

  private async enrichSignupOrigins(rows: EventRow[]): Promise<void> {
    const resolver = this.options.signupOriginResolver;
    if (resolver == null) return;
    const needing = rows.filter(
      (row) =>
        row.user_id != null &&
        (row.props as Record<string, unknown>)?.signup_origin == null
    );
    if (needing.length === 0) return;
    const userIds = [...new Set(needing.map((row) => Number(row.user_id)))];
    let origins: Map<number, string | null>;
    try {
      origins = await resolver(userIds);
    } catch (error) {
      console.error('[events] signup_origin enrichment failed:', error);
      return;
    }
    for (const row of needing) {
      const origin = origins.get(Number(row.user_id));
      if (origin != null) {
        row.props = {
          ...row.props,
          signup_origin: withoutBearerSegment(origin),
        };
      }
    }
  }

  waitForPendingFlush(): Promise<void> {
    return this.pendingFlush ?? Promise.resolve();
  }

  private maybeFlush() {
    const threshold = this.options.flushThreshold ?? EVENTS_FLUSH_THRESHOLD;
    if (this.buffer.length < threshold) return;
    if (this.pendingFlush != null) return;
    if (this.waitingForInterval) return;
    this.pendingFlush = this.flush().finally(() => {
      this.pendingFlush = null;
    });
  }
}
