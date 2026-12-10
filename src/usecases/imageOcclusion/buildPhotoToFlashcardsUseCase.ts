import type { Knex } from 'knex';

import { EventsRepository } from '../../data_layer/EventsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';
import {
  computeAiCreditBalance,
  purchasedCreditsOnly,
} from '../../lib/claude/aiCredits/balance';
import { boughtCreditsCover } from '../../lib/claude/aiCredits/creditPaidUpload/boughtCredits';
import {
  PhotoToFlashcardsUseCase,
  type PhotoTermsReader,
} from './PhotoToFlashcardsUseCase';

function photoTermsReader(database: Knex): PhotoTermsReader {
  const users = new UsersRepository(database);
  const boughtCreditReaders = purchasedCreditsOnly(
    createAiCreditReaders(database)
  );
  return {
    isThrowawayAddress: async (userId) =>
      (await users.getCardUsage(userId)).disposable_email === true,
    boughtCreditsCover: async (userId, now) =>
      boughtCreditsCover(
        await computeAiCreditBalance(userId, now, boughtCreditReaders)
      ),
  };
}

export function buildPhotoToFlashcardsUseCase(
  database: Knex
): PhotoToFlashcardsUseCase {
  return new PhotoToFlashcardsUseCase(
    new EventsRepository(database),
    photoTermsReader(database)
  );
}
