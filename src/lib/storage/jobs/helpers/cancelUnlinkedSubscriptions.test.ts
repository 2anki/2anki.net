import { vi } from 'vitest';

import { InMemorySuppressionEventsRepository } from '../../../../data_layer/SuppressionEventsRepository';
import { emailHash } from '../../../emailHash';
import { ProcessSendgridEventsUseCase } from '../../../../usecases/email/ProcessSendgridEventsUseCase';
import { unlinkedSubscriptionMessage } from './cancelUnlinkedSubscriptions';

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: vi.fn() };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../../../../services/events/track', () => ({
  track: vi.fn(),
}));

describe('unlinkedSubscriptionMessage', () => {
  const address = 'subscriber@example.com';

  it('tags the notice with a category the mail webhook records as ours', async () => {
    const message = unlinkedSubscriptionMessage(address);
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'bounce',
        type: 'bounce',
        sg_event_id: 'evt-unlinked',
        timestamp: 1_780_000_000,
        category: message.categories,
      },
    ]);

    expect(message.categories).toEqual(['unlinked-subscription']);
    expect(result.recorded).toBe(1);
    expect(await repo.isSuppressed(emailHash(address))).toBe(true);
  });
});
