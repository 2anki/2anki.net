import type { Knex } from 'knex';

import { AiGiftReminderRepository } from '../../data_layer/AiGiftReminderRepository';
import { JobLockRepository } from '../../data_layer/JobLockRepository';
import SuppressionEventsRepository from '../../data_layer/SuppressionEventsRepository';
import { emailHash } from '../../lib/emailHash';
import { getFeatureFlag } from '../../lib/featureFlags/getFeatureFlag';
import { AI_CREDITS_GIFT_FLAG } from '../../lib/featureFlags/aiCreditsGift';
import type { AiGiftReminderMailer } from '../../services/EmailService/EmailService';
import { getEventsSink } from '../../services/events/eventsSinkInstance';
import { SendAiGiftReminderUseCase } from './SendAiGiftReminderUseCase';
import { createPayingAccountCheck } from './createPayingAccountCheck';

export function createSendAiGiftReminderUseCase(
  database: Knex,
  mailer: AiGiftReminderMailer
): SendAiGiftReminderUseCase {
  const suppressions = new SuppressionEventsRepository(database);
  return new SendAiGiftReminderUseCase({
    reminders: new AiGiftReminderRepository(database),
    mailer,
    isEmailSuppressed: (email) => suppressions.isSuppressed(emailHash(email)),
    isPayingAccount: createPayingAccountCheck(database),
    giftSwitchOn: () => getFeatureFlag(AI_CREDITS_GIFT_FLAG, false),
    lock: new JobLockRepository(database),
    events: getEventsSink(),
    now: () => new Date(),
  });
}
