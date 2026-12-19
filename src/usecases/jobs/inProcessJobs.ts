import JobRepository from '../../data_layer/JobRepository';

export const RESTARTED_DURING_IMPORT_REASON =
  '2anki.net restarted before this import finished. Import the file again.';

interface InProcessJob {
  objectId: string;
  owner: string;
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

export async function failInProcessJobs(
  jobRepository: JobRepository
): Promise<number> {
  const jobs = [...running.values()];
  running.clear();
  let failed = 0;
  for (const job of jobs) {
    const row = await jobRepository.updateJobStatus(
      job.objectId,
      job.owner,
      'failed',
      RESTARTED_DURING_IMPORT_REASON
    );
    if (row != null) failed += 1;
  }
  return failed;
}
