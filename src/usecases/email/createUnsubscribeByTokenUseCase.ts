import type { Knex } from 'knex';

import { EmailOptOutRepository } from '../../data_layer/EmailOptOutRepository';
import { EmailPreferencesRepository } from '../../data_layer/EmailPreferencesRepository';
import { UnsubscribeRecipientRepository } from '../../data_layer/UnsubscribeRecipientRepository';
import { UnsubscribeByTokenUseCase } from './UnsubscribeByTokenUseCase';

export function createUnsubscribeByTokenUseCase(
  database: Knex
): UnsubscribeByTokenUseCase {
  return new UnsubscribeByTokenUseCase(
    new UnsubscribeRecipientRepository(database),
    new EmailOptOutRepository(database),
    new EmailPreferencesRepository(database)
  );
}
