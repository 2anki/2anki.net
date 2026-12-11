import type { Knex } from 'knex';

import { EventsRepository } from '../../data_layer/EventsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';
import {
  type AiCreditBalanceReaders,
  computeAiCreditBalance,
  purchasedCreditsOnly,
  sumCreditsLeft,
} from '../../lib/claude/aiCredits/balance';
import {
  BOUGHT_CREDITS_RESERVED_PER_CALL,
  boughtCreditsCover,
} from '../../lib/claude/aiCredits/creditPaidUpload/boughtCredits';
import {
  PhotoToFlashcardsUseCase,
  type PhotoTermsReader,
} from './PhotoToFlashcardsUseCase';

async function holdsBoughtCredits(
  userId: number,
  now: Date,
  boughtCreditReaders: AiCreditBalanceReaders
): Promise<boolean> {
  const balance = await computeAiCreditBalance(
    userId,
    now,
    boughtCreditReaders
  );
  if (balance == null) return false;
  if (balance.allowance === 0) return boughtCreditsCover(balance);
  const packs = await boughtCreditReaders.activeGrantsLeft(userId, now);
  return sumCreditsLeft(packs) >= BOUGHT_CREDITS_RESERVED_PER_CALL;
}

function photoTermsReader(database: Knex): PhotoTermsReader {
  const users = new UsersRepository(database);
  const boughtCreditReaders = purchasedCreditsOnly(
    createAiCreditReaders(database)
  );
  return {
    isThrowawayAddress: async (userId) =>
      (await users.getCardUsage(userId)).disposable_email === true,
    boughtCreditsCover: (userId, now) =>
      holdsBoughtCredits(userId, now, boughtCreditReaders),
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
