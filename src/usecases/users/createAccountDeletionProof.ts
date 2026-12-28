import type { Knex } from 'knex';

import { AccountDeletionCodeRepository } from '../../data_layer/AccountDeletionCodeRepository';
import { MigrationHistoryRepository } from '../../data_layer/MigrationHistoryRepository';
import OauthIdentitiesRepository from '../../data_layer/OauthIdentitiesRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import type AuthenticationService from '../../services/AuthenticationService';
import type { IEmailService } from '../../services/EmailService/EmailService';
import {
  CheckAccountDeletionProofUseCase,
  MARKED_SESSIONS_MIGRATION,
} from './CheckAccountDeletionProofUseCase';
import { SendAccountDeletionCodeUseCase } from './SendAccountDeletionCodeUseCase';

export function createAccountDeletionProof(
  database: Knex,
  authService: AuthenticationService,
  emailService: IEmailService
) {
  const usersRepo = new UsersRepository(database);
  const codesRepo = new AccountDeletionCodeRepository(database);
  return {
    check: new CheckAccountDeletionProofUseCase(
      usersRepo,
      new OauthIdentitiesRepository(database),
      codesRepo,
      (plain, hash) => authService.comparePasswordYielding(plain, hash),
      (token) => authService.sessionMarkOf(token),
      () =>
        new MigrationHistoryRepository(database).appliedAt(
          MARKED_SESSIONS_MIGRATION
        )
    ),
    sendCode: new SendAccountDeletionCodeUseCase(
      usersRepo,
      codesRepo,
      emailService
    ),
  };
}
