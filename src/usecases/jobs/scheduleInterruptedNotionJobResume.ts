import type { Knex } from 'knex';

import JobRepository from '../../data_layer/JobRepository';
import TokenRepository from '../../data_layer/TokenRepository';
import { UserPassRepository } from '../../data_layer/UserPassRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { runConversion } from '../../lib/conversionPool';
import { registerSchedulerTimer } from '../../lib/scheduling/timerRegistry';
import AuthenticationService from '../../services/AuthenticationService';
import { ResolveOwnerPayingUseCase } from './ResolveOwnerPayingUseCase';
import { ResumeInterruptedNotionJobsUseCase } from './ResumeInterruptedNotionJobsUseCase';
import { INTERRUPTED_JOB_SWEEP_DELAY_MS } from './scheduleInterruptedJobSweep';

export function createResumeInterruptedNotionJobsUseCase(
  database: Knex
): ResumeInterruptedNotionJobsUseCase {
  const users = new UsersRepository(database);
  return new ResumeInterruptedNotionJobsUseCase({
    jobs: new JobRepository(database),
    users,
    paying: new ResolveOwnerPayingUseCase(
      users,
      new AuthenticationService(new TokenRepository(database), users),
      new UserPassRepository(database),
      database
    ),
    dispatch: runConversion,
  });
}

export function scheduleInterruptedNotionJobResume(
  useCase: Pick<ResumeInterruptedNotionJobsUseCase, 'execute'>
): NodeJS.Timeout {
  const handle = setTimeout(() => {
    useCase.execute(new Date()).catch((error: unknown) => {
      console.error(
        '[jobs/resume] Resuming Notion jobs interrupted by a restart failed',
        error
      );
    });
  }, INTERRUPTED_JOB_SWEEP_DELAY_MS);
  return registerSchedulerTimer(handle);
}
