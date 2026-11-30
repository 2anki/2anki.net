import { vi } from 'vitest';
import knex from 'knex';

import { createSendAiGiftReminderUseCase } from './createSendAiGiftReminderUseCase';
import { SendAiGiftReminderUseCase } from './SendAiGiftReminderUseCase';

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: vi.fn() }),
}));

const db = knex({ client: 'pg' });

const mailer = {
  previewAiGiftReminderEmail: vi.fn(),
  sendAiGiftReminderEmail: vi.fn(),
};

describe('createSendAiGiftReminderUseCase', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('builds the use case on the real clock, so a send after the gift ends is refused before any read', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T08:00:00.000Z'));

    const useCase = createSendAiGiftReminderUseCase(db, mailer);
    const result = await useCase.execute({ dryRun: false, previewTo: null });

    expect(useCase).toBeInstanceOf(SendAiGiftReminderUseCase);
    expect(result).toMatchObject({ count: 0, refused: 'gift_ended' });
    expect(mailer.sendAiGiftReminderEmail).not.toHaveBeenCalled();
  });
});
