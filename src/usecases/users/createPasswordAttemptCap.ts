import type { Knex } from 'knex';

import { PasswordAttemptsRepository } from '../../data_layer/PasswordAttemptsRepository';
import { PasswordAttemptCap } from '../../services/PasswordAttemptCap';

export function createPasswordAttemptCap(database: Knex): PasswordAttemptCap {
  return new PasswordAttemptCap(new PasswordAttemptsRepository(database));
}
