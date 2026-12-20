import { vi } from 'vitest';
import knex from 'knex';

import { createSendWeeklyOpsEmailUseCase } from './createSendWeeklyOpsEmailUseCase';
import { SendWeeklyOpsEmailUseCase } from './SendWeeklyOpsEmailUseCase';

const db = knex({ client: 'pg' });

describe('createSendWeeklyOpsEmailUseCase', () => {
  afterAll(async () => {
    await db.destroy();
  });

  it('builds the use case, which waits for Monday 06:00 UTC before reading anything', async () => {
    const sendOpsAlertEmail = vi.fn();

    const useCase = createSendWeeklyOpsEmailUseCase(db, { sendOpsAlertEmail });
    const outcome = await useCase.execute(new Date('2026-12-07T05:00:00.000Z'));

    expect(useCase).toBeInstanceOf(SendWeeklyOpsEmailUseCase);
    expect(outcome).toEqual({ status: 'too_early', week: '2026-11-30' });
    expect(sendOpsAlertEmail).not.toHaveBeenCalled();
  });
});
