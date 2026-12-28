import { AsyncLocalStorage } from 'node:async_hooks';

// Cancel in My decks deletes the job row, and that row is the only thing every
// process running the job can see: the conversion child, the other pm2 color
// and the parent running a restart. Each metered call of a conversion opened
// with a job reads it, so a cancelled job makes no further Claude calls while
// the calls already running finish and are billed as made.
export interface CancellableJob {
  jobRowId: number | null;
  cancelled: () => Promise<boolean>;
}

interface CancelScope {
  job: CancellableJob;
  seen: boolean;
}

const scope = new AsyncLocalStorage<CancelScope>();

export function runCancellableConversion<T>(
  job: CancellableJob,
  run: () => Promise<T>
): Promise<T> {
  return scope.run({ job, seen: false }, run);
}

export async function conversionWasCancelled(): Promise<boolean> {
  const current = scope.getStore();
  if (current == null) return false;
  if (current.seen) return true;
  let cancelled: boolean;
  try {
    cancelled = await current.job.cancelled();
  } catch (error) {
    console.warn('[conversion-cancel] could not read the job, continuing', {
      job: current.job.jobRowId,
      name: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
  if (cancelled && !current.seen) {
    current.seen = true;
    console.info('[conversion-cancel] job cancelled, no further AI calls', {
      job: current.job.jobRowId,
    });
  }
  return current.seen;
}
