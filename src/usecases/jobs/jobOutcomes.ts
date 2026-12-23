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
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.allSettled([...recording]), deadline]);
  clearTimeout(timer);
  return recording.size;
}
