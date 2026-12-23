import { errorName } from '../../lib/log/errorName';

// Conversions answer their request before they end, so nothing awaits the
// write that records how they ended. Shutdown waits for these before it closes
// the database.
const recording = new Set<Promise<void>>();

export function resetJobOutcomesForTesting(): void {
  recording.clear();
}

export function trackJobOutcome(outcome: Promise<unknown>): void {
  const tracked: Promise<void> = outcome
    .then(
      () => undefined,
      (error: unknown) => {
        console.error('[jobs/outcome] could not record how a job ended', {
          error: errorName(error),
        });
      }
    )
    .finally(() => recording.delete(tracked));
  recording.add(tracked);
}

export async function drainJobOutcomes(timeoutMs: number): Promise<number> {
  if (recording.size === 0) return 0;
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve();
    }, timeoutMs);
  });
  // A tracked chain can register another, so one snapshot is not enough.
  while (recording.size > 0 && !expired) {
    await Promise.race([Promise.allSettled([...recording]), deadline]);
  }
  clearTimeout(timer);
  return recording.size;
}
