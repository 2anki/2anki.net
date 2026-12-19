import type { Knex } from 'knex';
import JobRepository, { type JobCompletion } from './JobRepository';
import UsersRepository from './UsersRepository';
import type Jobs from './public/Jobs';

export interface JobCompletionStore {
  completeAndCountCards(
    objectId: string,
    owner: string,
    completion: JobCompletion
  ): Promise<Jobs | undefined>;
  findJob(objectId: string, owner: string): Promise<Jobs | undefined>;
}

// The done write and the card count commit together: a count that fails rolls
// the done write back, so a job is never done with its cards uncounted, and
// cards are only counted by the run whose done write applied.
export function createJobCompletionStore(database: Knex): JobCompletionStore {
  return {
    completeAndCountCards: (objectId, owner, completion) =>
      database.transaction(async (trx) => {
        const completed = await new JobRepository(trx).markDoneIfOpen(
          objectId,
          owner,
          completion
        );
        if (completed != null) {
          await new UsersRepository(trx).incrementCardUsage(
            owner,
            completion.cardCount
          );
        }
        return completed;
      }),
    findJob: (objectId, owner) =>
      new JobRepository(database).findJobById(objectId, owner),
  };
}
