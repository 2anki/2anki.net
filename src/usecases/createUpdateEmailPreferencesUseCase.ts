import type { Knex } from 'knex';

import { EmailOptOutRepository } from '../data_layer/EmailOptOutRepository';
import { EmailPreferencesRepository } from '../data_layer/EmailPreferencesRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { UpdateEmailPreferencesUseCase } from './UpdateEmailPreferencesUseCase';

export function createUpdateEmailPreferencesUseCase(
  database: Knex
): UpdateEmailPreferencesUseCase {
  return new UpdateEmailPreferencesUseCase(
    new EmailPreferencesRepository(database),
    new EmailOptOutRepository(database),
    new UsersRepository(database)
  );
}
