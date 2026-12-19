import type { Knex } from 'knex';
import JobRepository, { type JobCompletion } from './JobRepository';
import UsersRepository from './UsersRepository';
import type Jobs from './public/Jobs';

export interface CardLimitedCompletion {
  job: Jobs | undefined;
  overLimit: boolean;
}

export interface JobCompletionStore {
  completeAndCountCards(
    objectId: string,
    owner: string,
    completion: JobCompletion
  ): Promise<Jobs | undefined>;
  completeWithinCardLimit(
    objectId: string,
    owner: string,
    completion: JobCompletion,
    cardLimit: number
  ): Promise<CardLimitedCompletion>;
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
    // A count that no longer fits the month (a parallel conversion counted
    // first) rolls the done write back, so the caller can cut the deck to what
    // is left and complete again; nothing is ever counted that was not delivered.
    completeWithinCardLimit: async (objectId, owner, completion, cardLimit) => {
      const trx = await database.transaction();
      try {
        const completed = await new JobRepository(trx).markDoneIfOpen(
          objectId,
          owner,
          completion
        );
        if (completed == null) {
          await trx.commit();
          return { job: undefined, overLimit: false };
        }
        const fits = await new UsersRepository(trx).addCardUsageWithinLimit(
          owner,
          completion.cardCount,
          cardLimit
        );
        if (fits) {
          await trx.commit();
          return { job: completed, overLimit: false };
        }
        await trx.rollback();
        return { job: undefined, overLimit: true };
      } catch (error) {
        try {
          await trx.rollback();
        } catch (rollbackError) {
          console.error(
            '[createJobCompletionStore] rollback after a failed completion also failed',
            rollbackError
          );
        }
        throw error;
      }
    },
    findJob: (objectId, owner) =>
      new JobRepository(database).findJobById(objectId, owner),
  };
}
