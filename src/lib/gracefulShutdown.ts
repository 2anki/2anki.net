import type http from 'http';
import type { Knex } from 'knex';
import {
  describeConversionPool,
  shutdownConversionPool,
  POOL_CLOSE_TIMEOUT_MS,
} from './conversionPool';
import { clearSchedulerTimers } from './scheduling/timerRegistry';
import { shutdownAnkifyExportScheduler } from './ankify/scheduler/instance';
import { getEventsSink } from '../services/events/eventsSinkInstance';
import { drainMagicLinkDeliveries } from '../services/magicLinkDeliveries';
import JobRepository from '../data_layer/JobRepository';
import { failInProcessJobs } from '../usecases/jobs/inProcessJobs';
import { drainJobOutcomes } from '../usecases/jobs/jobOutcomes';

// pm2 sends SIGINT then escalates to SIGKILL after kill_timeout
// (ecosystem.blue-green.config.js). Blue-green puts the new color live before
// the old color drains, and the deploy script waits for the old color's uploads
// before it sends the signal, so this budget is the backstop, not the time an
// upload gets.
export const PM2_KILL_TIMEOUT_MS = 90_000;
// Reserve under PM2_KILL_TIMEOUT_MS so process.exit fires before pm2's SIGKILL.
export const SHUTDOWN_TIMEOUT_MS = 85_000;
// The drain budget the conversion child pool gets: it keeps dispatching queued
// tasks and waits for in-flight ones, then on this timeout rejects the stragglers
// (callers mark the job interrupted) and SIGKILLs the child groups. A large
// Notion deck (pagination plus image/PDF downloads plus the Python .apkg build)
// can run past the old 23s window; the 80s budget lets it finish.
export const POOL_DRAIN_TIMEOUT_MS = POOL_CLOSE_TIMEOUT_MS + 3_000;
// A synchronous upload holds its connection open while its conversion runs in
// the pool, so the HTTP close and the pool drain run together: closing HTTP
// first (the 2s budget from #4186) severed every upload the pool was about to
// finish, one to three per deploy and 23 on 2026-10-09, logged as "- -"
// right after "HTTP server drained in 2002ms". Idle connections still close at
// once. Once the pool has drained, whatever is still open gets this long to
// persist and stream its response, then is severed, so an SSE stream or a
// stalled transfer cannot hold the clock (#4177).
export const HTTP_CLOSE_GRACE_MS = 10_000;
// The sever never fires later than this far into the shutdown, whatever the
// grace says, so the events sink and the DB teardown keep a slice of the clock
// after a pool drain that ran to its own timeout.
export const HTTP_CLOSE_DEADLINE_MS = SHUTDOWN_TIMEOUT_MS - 2_000;
// A magic-link request answers before its token is stored and mailed. Those
// deliveries ran alongside the HTTP and pool drains, so whatever is left is a
// slow send; this bounds the wait so it cannot eat the events sink's slice.
export const MAGIC_LINK_DRAIN_TIMEOUT_MS = 5_000;
// The pool drain rejects its stragglers, and their callers then write the job
// status. A drain that ran to its own timeout leaves nothing before the
// deadline, and that is when there are stragglers, so these writes always get
// at least the minimum, taken from the reserve under the hard exit.
export const JOB_OUTCOME_DRAIN_TIMEOUT_MS = 5_000;
export const JOB_OUTCOME_DRAIN_MIN_MS = 1_000;
// The export was told to stop when shutdown began; a stalled Notion call can
// still hold it. It also holds a database connection, and the pool close waits
// for held connections, so after giving up on it the close is bounded as well.
export const ANKIFY_EXPORT_DRAIN_TIMEOUT_MS = 5_000;
export const DATABASE_CLOSE_AFTER_STALLED_EXPORT_MS = 500;

let shuttingDown = false;

export function resetGracefulShutdownStateForTesting(): void {
  shuttingDown = false;
}

type DrainPhase =
  | 'HTTP server and conversion pool'
  | 'HTTP server'
  | 'Job outcomes'
  | 'Magic-link deliveries'
  | 'Events sink'
  | 'In-process jobs'
  | 'Conversion pool'
  | 'Ankify export'
  | 'Database pool';

export function describeActiveResources(): Record<string, number> {
  const tally: Record<string, number> = {};
  for (const kind of process.getActiveResourcesInfo()) {
    tally[kind] = (tally[kind] ?? 0) + 1;
  }
  return tally;
}

export function describeDatabasePool(database: Knex): {
  used: number;
  free: number;
  pendingAcquires: number;
  pendingCreates: number;
} | null {
  const pool = (
    database as unknown as {
      client?: {
        pool?: {
          numUsed?: () => number;
          numFree?: () => number;
          numPendingAcquires?: () => number;
          numPendingCreates?: () => number;
        };
      };
    }
  ).client?.pool;
  if (pool?.numUsed == null) return null;
  return {
    used: pool.numUsed(),
    free: pool.numFree?.() ?? 0,
    pendingAcquires: pool.numPendingAcquires?.() ?? 0,
    pendingCreates: pool.numPendingCreates?.() ?? 0,
  };
}

async function endsWithin(
  work: Promise<void>,
  timeoutMs: number
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const ended = await Promise.race([work.then(() => true), timedOut]);
  clearTimeout(timer);
  return ended;
}

async function timedPhase(phase: DrainPhase, run: () => Promise<void>) {
  const startedAt = Date.now();
  await run();
  console.info(`${phase} drained in ${Date.now() - startedAt}ms`);
}

// console.error prints nested objects past two levels as [Object], which would
// hide which worker held which task. The run lists go in as text.
function conversionPoolForLog() {
  const pool = describeConversionPool();
  if (pool == null) return null;
  return {
    ...pool,
    uploadRuns: JSON.stringify(pool.uploadRuns),
    backgroundRuns: JSON.stringify(pool.backgroundRuns),
  };
}

export async function gracefulShutdown(
  signal: string,
  server: http.Server,
  database: Knex
): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`${signal} received — draining HTTP, conversion pool, DB pool`);

  const clearedTimers = clearSchedulerTimers();
  if (clearedTimers > 0) {
    console.info(`Cleared ${clearedTimers} scheduler timer(s)`);
  }

  const ankifyExportStopped = shutdownAnkifyExportScheduler();

  const startedAt = Date.now();
  let phase: DrainPhase = 'HTTP server and conversion pool';
  const hardExit = setTimeout(() => {
    console.error(
      `Graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms during ${phase.toLowerCase()} drain — forcing exit`,
      {
        activeResources: describeActiveResources(),
        databasePool: describeDatabasePool(database),
        conversionPool: conversionPoolForLog(),
      }
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  hardExit.unref();

  const poolDrained = timedPhase('Conversion pool', async () => {
    try {
      await shutdownConversionPool({ timeoutMs: POOL_DRAIN_TIMEOUT_MS });
    } catch (err) {
      console.error('Conversion pool drain failed:', err);
    }
  });

  await timedPhase('HTTP server', async () => {
    server.closeIdleConnections?.();
    let closed = false;
    const closedPromise = new Promise<void>((resolve) =>
      server.close(() => {
        closed = true;
        resolve();
      })
    );
    let sever: NodeJS.Timeout | undefined;
    void poolDrained.then(() => {
      if (closed) return;
      const untilDeadline = startedAt + HTTP_CLOSE_DEADLINE_MS - Date.now();
      const graceMs = Math.max(0, Math.min(HTTP_CLOSE_GRACE_MS, untilDeadline));
      sever = setTimeout(() => {
        console.warn(
          `HTTP close exceeded ${graceMs}ms after the conversion pool drained — severing remaining connections`
        );
        server.closeAllConnections?.();
      }, graceMs);
      sever.unref();
    });
    await closedPromise;
    clearTimeout(sever);
  });

  phase = 'Conversion pool';
  await poolDrained;

  phase = 'Job outcomes';
  await timedPhase('Job outcomes', async () => {
    const untilDeadline = startedAt + HTTP_CLOSE_DEADLINE_MS - Date.now();
    const unrecorded = await drainJobOutcomes(
      Math.max(
        JOB_OUTCOME_DRAIN_MIN_MS,
        Math.min(JOB_OUTCOME_DRAIN_TIMEOUT_MS, untilDeadline)
      )
    );
    if (unrecorded > 0) {
      console.warn(`[shutdown] ${unrecorded} job outcome(s) still unrecorded`);
    }
  });

  phase = 'Magic-link deliveries';
  await timedPhase('Magic-link deliveries', async () => {
    const untilDeadline = startedAt + HTTP_CLOSE_DEADLINE_MS - Date.now();
    await drainMagicLinkDeliveries(
      Math.max(0, Math.min(MAGIC_LINK_DRAIN_TIMEOUT_MS, untilDeadline))
    );
  });

  // After the pool so the worker threads have finished flushing their own usage
  // rows into the main-thread sink; before the DB pool closes so the drained
  // rows still have a connection to land on.
  phase = 'Events sink';
  await timedPhase('Events sink', async () => {
    try {
      await getEventsSink().drain();
    } catch (err) {
      console.error('Events sink drain failed:', err);
    }
  });

  phase = 'Ankify export';
  let exportEnded = true;
  await timedPhase('Ankify export', async () => {
    const untilDeadline = startedAt + HTTP_CLOSE_DEADLINE_MS - Date.now();
    const budgetMs = Math.max(
      0,
      Math.min(ANKIFY_EXPORT_DRAIN_TIMEOUT_MS, untilDeadline)
    );
    exportEnded = await endsWithin(ankifyExportStopped, budgetMs);
    if (!exportEnded) {
      console.warn(
        `[shutdown] Ankify export still running after ${budgetMs}ms; no longer waiting for it`
      );
    }
  });

  // An .apkg import into Notion runs in this process, outside the pool, so the
  // pool drain never ends it, and its progress writes keep it newer than the
  // next color's boot, so that color's sweep never fails it either.
  phase = 'In-process jobs';
  await timedPhase('In-process jobs', async () => {
    try {
      const failed = await failInProcessJobs(new JobRepository(database));
      if (failed > 0) {
        console.info(`[shutdown] Failed ${failed} in-process job(s)`);
      }
    } catch (err) {
      console.error('Failing in-process jobs failed:', err);
    }
  });

  phase = 'Database pool';
  await timedPhase('Database pool', async () => {
    try {
      const closed = database.destroy();
      if (exportEnded) {
        await closed;
      } else if (
        !(await endsWithin(closed, DATABASE_CLOSE_AFTER_STALLED_EXPORT_MS))
      ) {
        console.warn(
          '[shutdown] Database pool still open; the stalled Ankify export holds a connection, which the exit closes'
        );
      }
    } catch (err) {
      console.error('Database pool teardown failed:', err);
    }
  });

  clearTimeout(hardExit);
  console.info(`${signal} drain complete — exiting cleanly`);
  process.exit(0);
}
