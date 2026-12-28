import type { Knex } from 'knex';
import JobRepository from './JobRepository';

export interface CancellableJobRow {
  objectId: string;
  owner: string;
  jobRowId: number | null;
}

// Cancel in My decks deletes the job row; a row that is gone is a cancelled job.
export function createJobCancelReader(
  db: Knex
): (job: CancellableJobRow) => Promise<boolean> {
  const jobs = new JobRepository(db);
  return async ({ objectId, owner }) =>
    (await jobs.findJobById(objectId, owner)) == null;
}
