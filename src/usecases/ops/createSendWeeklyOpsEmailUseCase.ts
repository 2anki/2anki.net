import type { Knex } from 'knex';

import AnonymousPassRepository from '../../data_layer/AnonymousPassRepository';
import { EventsMetricsRepository } from '../../data_layer/EventsMetricsRepository';
import PaidValueSubscriptionsRepository from '../../data_layer/PaidValueSubscriptionsRepository';
import { SubscriptionsSourceRepository } from '../../data_layer/SubscriptionsSourceRepository';
import UserPassRepository from '../../data_layer/UserPassRepository';
import { WeeklyOpsEmailRepository } from '../../data_layer/WeeklyOpsEmailRepository';
import { SUPPORT_CC_ADDRESS } from '../../lib/constants';
import type { IEmailService } from '../../services/EmailService/EmailService';
import { BusinessMetricsService } from '../../services/ops/BusinessMetricsService';
import { PaidValueMonitorService } from '../../services/ops/PaidValueMonitorService';
import { WeeklyOpsFiguresService } from '../../services/ops/WeeklyOpsFiguresService';
import { SendWeeklyOpsEmailUseCase } from './SendWeeklyOpsEmailUseCase';

export function createSendWeeklyOpsEmailUseCase(
  database: Knex,
  emailService: Pick<IEmailService, 'sendOpsAlertEmail'>
): SendWeeklyOpsEmailUseCase {
  const events = new EventsMetricsRepository(database);
  const paidValue = new PaidValueMonitorService({
    userPasses: new UserPassRepository(database),
    anonymousPasses: new AnonymousPassRepository(database),
    subscriptions: new PaidValueSubscriptionsRepository(database),
    events,
  });
  const figures = new WeeklyOpsFiguresService({
    businessMetrics: () =>
      new BusinessMetricsService({
        subscriptionsRepository: new SubscriptionsSourceRepository(database),
      }).getMetrics(),
    passSalesBetween: (start, end) => events.passSalesBetween(start, end),
    paidValue: (since, until) => paidValue.getStatus(since, until),
  });
  return new SendWeeklyOpsEmailUseCase({
    claims: new WeeklyOpsEmailRepository(database),
    figures,
    send: (subject, body) =>
      emailService.sendOpsAlertEmail(
        'weekly-ops',
        SUPPORT_CC_ADDRESS,
        subject,
        body
      ),
  });
}
