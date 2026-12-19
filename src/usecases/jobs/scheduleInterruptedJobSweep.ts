import JobRepository from '../../data_layer/JobRepository';
import { registerSchedulerTimer } from '../../lib/scheduling/timerRegistry';

export const INTERRUPTED_JOB_SWEEP_DELAY_MS = 10 * 60 * 1000;

async function sweepJobsOrphanedBefore(
  jobRepository: JobRepository,
  bootedAt: Date
) {
  const legacy = await jobRepository.failStrandedLegacyJobs(bootedAt);
  const claude = await jobRepository.markInterruptedClaudeJobs(bootedAt);
  const notion = await jobRepository.markInterruptedNotionJobs(bootedAt);
  console.info('[startup] Swept jobs orphaned before boot', {
    bootedAt: bootedAt.toISOString(),
    claude,
    notion,
    legacy,
  });
}

export function scheduleInterruptedJobSweep(
  jobRepository: JobRepository,
  bootedAt: Date
): NodeJS.Timeout {
  const handle = setTimeout(() => {
    sweepJobsOrphanedBefore(jobRepository, bootedAt).catch((error) => {
      console.error(
        '[startup] Sweep of jobs orphaned before boot failed',
        error
      );
    });
  }, INTERRUPTED_JOB_SWEEP_DELAY_MS);
  return registerSchedulerTimer(handle);
}
