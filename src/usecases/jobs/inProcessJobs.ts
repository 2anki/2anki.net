import JobRepository from '../../data_layer/JobRepository';
import { errorWithoutObjectIds } from '../../lib/log/errorWithoutObjectIds';

export const RESTARTED_DURING_IMPORT_REASON =
  '2anki.net restarted before this import finished. Import the file again.';

interface InProcessJob {
  objectId: string;
  jobRowId: number | null;
  owner: string;
  statusAtShutdown: 'failed' | 'interrupted';
  reasonAtShutdown: string;
}

const running = new Map<string, InProcessJob>();

export function resetInProcessJobsForTesting(): void {
  running.clear();
}

export async function runInProcessJob(
  job: InProcessJob,
  run: () => Promise<void>
): Promise<void> {
  const key = `${job.owner}:${job.objectId}`;
  running.set(key, job);
  try {
    await run();
  } finally {
    running.delete(key);
  }
}

async function endAtShutdown(
  jobRepository: JobRepository,
  job: InProcessJob
): Promise<boolean> {
  try {
    const row = await jobRepository.updateJobStatus(
      job.objectId,
      job.owner,
      job.statusAtShutdown,
      job.reasonAtShutdown
    );
    return row != null;
  } catch (err) {
    console.error('[shutdown] Could not end an in-process job', {
      job: job.jobRowId,
      err: errorWithoutObjectIds(err),
    });
    return false;
  }
}

export async function failInProcessJobs(
  jobRepository: JobRepository
): Promise<number> {
  const jobs = [...running.values()];
  running.clear();
  let ended = 0;
  for (const job of jobs) {
    if (await endAtShutdown(jobRepository, job)) ended += 1;
  }
  return ended;
}
