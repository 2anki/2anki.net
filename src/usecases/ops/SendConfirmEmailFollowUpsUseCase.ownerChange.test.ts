import { vi } from 'vitest';

import { SendConfirmEmailFollowUpsUseCase } from './SendConfirmEmailFollowUpsUseCase';
import { confirmEmailNoticeKey } from './SendConfirmEmailNoticesUseCase';
import { InMemorySubscriptionRecoveryNotificationsRepository } from '../../data_layer/SubscriptionRecoveryNotificationsRepository';

const EMAIL = 'a@x.test';

describe('SendConfirmEmailFollowUpsUseCase when the account leaves the address mid-run', () => {
  it('counts the address as not sent and frees it for the next run', async () => {
    const sent = new InMemorySubscriptionRecoveryNotificationsRepository();
    await sent.recordNotified(confirmEmailNoticeKey(EMAIL));
    const owners = [1, 2, 2, 2];
    const used = new Set<string>();
    const send = vi
      .fn<(to: string, signInToken: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    let tokenNumber = 0;
    const useCase = new SendConfirmEmailFollowUpsUseCase({
      accounts: { findCandidateEmails: async () => [EMAIL] },
      sent,
      emailService: { sendConfirmEmailFollowUp: send },
      lockedOutAccountId: async () => owners.shift() ?? null,
      signInLinks: {
        create: vi.fn(async () => {}),
        markUsed: vi.fn(async (token: string) => {
          used.add(token);
        }),
      },
      lock: {
        runExclusively: async (_key, fn) => {
          await fn();
          return true;
        },
      },
      newToken: () => `token-${++tokenNumber}`,
      now: () => new Date('2026-12-18T09:00:00.000Z'),
    });

    const first = await useCase.execute(false);
    const second = await useCase.execute(false);

    expect(first).toEqual({
      count: 0,
      failed: 0,
      suppressed: 1,
      alreadyRunning: false,
      dryRun: false,
    });
    expect([...used]).toEqual(['token-1']);
    expect(second).toMatchObject({ count: 1, suppressed: 0, failed: 0 });
    expect(send.mock.calls).toEqual([[EMAIL, 'token-2']]);
  });
});
