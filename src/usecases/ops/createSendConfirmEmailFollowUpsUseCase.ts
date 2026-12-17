import type { Knex } from 'knex';

import { JobLockRepository } from '../../data_layer/JobLockRepository';
import { MagicTokenRepository } from '../../data_layer/MagicTokenRepository';
import { SubscriptionRecoveryNotificationsRepository } from '../../data_layer/SubscriptionRecoveryNotificationsRepository';
import { UnprovenPlanAccountsRepository } from '../../data_layer/UnprovenPlanAccountsRepository';
import { lockedOutAccountId } from '../../lib/subscriptions/payerAddressProof';
import type { IEmailService } from '../../services/EmailService/EmailService';
import { newMagicLinkToken } from '../../services/UsersService';
import { SendConfirmEmailFollowUpsUseCase } from './SendConfirmEmailFollowUpsUseCase';

export function createSendConfirmEmailFollowUpsUseCase(
  database: Knex,
  emailService: Pick<IEmailService, 'sendConfirmEmailFollowUp'>
): SendConfirmEmailFollowUpsUseCase {
  return new SendConfirmEmailFollowUpsUseCase({
    accounts: new UnprovenPlanAccountsRepository(database),
    sent: new SubscriptionRecoveryNotificationsRepository(database),
    emailService,
    lockedOutAccountId: (email) => lockedOutAccountId(database, email),
    signInLinks: new MagicTokenRepository(database),
    lock: new JobLockRepository(database),
    newToken: newMagicLinkToken,
    now: () => new Date(),
  });
}
