import { vi, type Mock } from 'vitest';
import { SendPauseResumeWarningsUseCase } from './SendPauseResumeWarningsUseCase';
import type {
  IPauseResumeWarningRepository,
  PausedSubscriptionRow,
} from '../../data_layer/PauseResumeWarningRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';

const NOW = new Date('2026-08-05T12:00:00Z');
const RESUMES_AT_SECONDS = Math.floor(
  new Date('2026-08-07T12:00:00Z').getTime() / 1000
);

class OneRowRepository implements IPauseResumeWarningRepository {
  constructor(private readonly rows: PausedSubscriptionRow[]) {}

  async findPausedResumingBetween() {
    return this.rows;
  }

  async claimNotice() {
    return true;
  }

  async releaseNotice() {}
}

function stripeSubscription(
  amount: number,
  currency: string,
  interval: string
): string {
  return JSON.stringify({
    pause_collection: { behavior: 'void', resumes_at: RESUMES_AT_SECONDS },
    currency,
    quantity: 1,
    discount: null,
    discounts: [],
    plan: { amount, currency, interval, interval_count: 1 },
  });
}

describe('SendPauseResumeWarningsUseCase with a full Stripe subscription payload', () => {
  it.each([
    [799, 'usd', 'month', { amount: '$7.99', interval: 'month' }],
    [6400, 'usd', 'year', { amount: '$64.00', interval: 'year' }],
    [799, 'eur', 'month', { amount: '€7.99', interval: 'month' }],
    [2000, 'eur', 'year', { amount: '€20.00', interval: 'year' }],
  ])(
    'prices a single-unit, undiscounted %s %s %s plan',
    async (amount, currency, interval, expected) => {
      const repo = new OneRowRepository([
        {
          email: 'stripe@example.com',
          linked_email: null,
          payload: stripeSubscription(amount, currency, interval),
        },
      ]);
      const emailService = {
        sendSubscriptionResumingSoonEmail: vi.fn().mockResolvedValue(undefined),
      } as unknown as IEmailService;

      await new SendPauseResumeWarningsUseCase(repo, emailService).execute(NOW);

      expect(
        (emailService.sendSubscriptionResumingSoonEmail as Mock).mock
          .calls[0][2]
      ).toEqual(expected);
    }
  );
});
