import { vi, type Mock } from 'vitest';
import {
  SendPauseResumeWarningsUseCase,
  formatAmount,
} from './SendPauseResumeWarningsUseCase';
import type {
  IPauseResumeWarningRepository,
  PausedSubscriptionRow,
} from '../../data_layer/PauseResumeWarningRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';

const NOW = new Date('2026-08-05T12:00:00Z');
const RESUMES_AT_SECONDS = Math.floor(
  new Date('2026-08-07T12:00:00Z').getTime() / 1000
);

const MONTHLY_PRICE = { amount: '$7.99', interval: 'month' };

function makePayload(
  resumesAt: number | null,
  amount: number | null = 799,
  plan: { currency?: string; interval?: string; interval_count?: number } = {}
): string {
  return JSON.stringify({
    pause_collection:
      resumesAt == null ? null : { behavior: 'void', resumes_at: resumesAt },
    plan: {
      amount,
      currency: 'usd',
      interval: 'month',
      interval_count: 1,
      ...plan,
    },
  });
}

async function priceSentFor(payload: string): Promise<unknown> {
  const repo = new FakeRepository();
  repo.rows = [{ email: 'stripe@example.com', linked_email: null, payload }];
  const emailService = makeEmailService();
  await new SendPauseResumeWarningsUseCase(repo, emailService).execute(NOW);
  return (emailService.sendSubscriptionResumingSoonEmail as Mock).mock
    .calls[0][2];
}

class FakeRepository implements IPauseResumeWarningRepository {
  rows: PausedSubscriptionRow[] = [];
  claimed = new Set<string>();
  lastWindow: [number, number] | null = null;

  async findPausedResumingBetween(from: number, to: number) {
    this.lastWindow = [from, to];
    return this.rows;
  }

  async claimNotice(email: string, resumesAt: Date) {
    const key = `${email}|${resumesAt.toISOString()}`;
    if (this.claimed.has(key)) {
      return false;
    }
    this.claimed.add(key);
    return true;
  }

  async releaseNotice(email: string, resumesAt: Date) {
    this.claimed.delete(`${email}|${resumesAt.toISOString()}`);
  }
}

function makeEmailService() {
  return {
    sendSubscriptionResumingSoonEmail: vi.fn().mockResolvedValue(undefined),
  } as unknown as IEmailService;
}

describe('SendPauseResumeWarningsUseCase', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends one warning per paused subscription inside the 3-day window', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const result = await useCase.execute(NOW);

    expect(result.count).toBe(1);
    expect(emailService.sendSubscriptionResumingSoonEmail).toHaveBeenCalledWith(
      'stripe@example.com',
      new Date(RESUMES_AT_SECONDS * 1000),
      MONTHLY_PRICE
    );
    expect(repo.lastWindow).toEqual([
      Math.floor(NOW.getTime() / 1000),
      Math.floor(NOW.getTime() / 1000) + 3 * 24 * 60 * 60,
    ]);
  });

  it('sends to the linked account email when the stripe email differs', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: 'account@example.com',
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    await useCase.execute(NOW);

    expect(emailService.sendSubscriptionResumingSoonEmail).toHaveBeenCalledWith(
      'account@example.com',
      expect.any(Date),
      MONTHLY_PRICE
    );
  });

  it('never sends twice for the same subscription and resume date', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const first = await useCase.execute(NOW);
    const second = await useCase.execute(NOW);

    expect(first.count).toBe(1);
    expect(second.count).toBe(0);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).toHaveBeenCalledTimes(1);
  });

  it('sends one warning when two subscriptions with different payer emails reach one account', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'payer@example.com',
        linked_email: 'account@example.com',
        payload: makePayload(RESUMES_AT_SECONDS),
      },
      {
        email: 'account@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const result = await useCase.execute(NOW);

    expect(result.count).toBe(1);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).toHaveBeenCalledTimes(1);
    expect(emailService.sendSubscriptionResumingSoonEmail).toHaveBeenCalledWith(
      'account@example.com',
      new Date(RESUMES_AT_SECONDS * 1000),
      MONTHLY_PRICE
    );
    expect([...repo.claimed]).toEqual([
      `account@example.com|${new Date(RESUMES_AT_SECONDS * 1000).toISOString()}`,
    ]);
  });

  it('warns the new address once when the account email changes after the warning went out', async () => {
    const repo = new FakeRepository();
    const row: PausedSubscriptionRow = {
      email: 'payer@example.com',
      linked_email: 'old@example.com',
      payload: makePayload(RESUMES_AT_SECONDS),
    };
    repo.rows = [row];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    await useCase.execute(NOW);
    row.linked_email = 'new@example.com';
    const afterChange = await useCase.execute(NOW);
    const nextDay = await useCase.execute(NOW);

    expect(afterChange.count).toBe(1);
    expect(nextDay.count).toBe(0);
    expect(
      (emailService.sendSubscriptionResumingSoonEmail as Mock).mock.calls.map(
        ([recipient]) => recipient
      )
    ).toEqual(['old@example.com', 'new@example.com']);
  });

  it('keys an unlinked subscription on its payer email, the address it is sent to', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const useCase = new SendPauseResumeWarningsUseCase(
      repo,
      makeEmailService()
    );

    await useCase.execute(NOW);

    expect([...repo.claimed]).toEqual([
      `stripe@example.com|${new Date(RESUMES_AT_SECONDS * 1000).toISOString()}`,
    ]);
  });

  it('releases the claim on the linked account email when its send fails, so the next run retries it', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'payer@example.com',
        linked_email: 'account@example.com',
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = {
      sendSubscriptionResumingSoonEmail: vi
        .fn()
        .mockRejectedValueOnce(new Error('smtp down'))
        .mockResolvedValue(undefined),
    } as unknown as IEmailService;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const release = vi.spyOn(repo, 'releaseNotice');
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const first = await useCase.execute(NOW);
    expect(release).toHaveBeenCalledWith(
      'account@example.com',
      new Date(RESUMES_AT_SECONDS * 1000)
    );
    expect(repo.claimed.size).toBe(0);
    const second = await useCase.execute(NOW);

    expect(first.count).toBe(0);
    expect(second.count).toBe(1);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).toHaveBeenLastCalledWith(
      'account@example.com',
      expect.any(Date),
      MONTHLY_PRICE
    );
  });

  it('claims the notice before the email goes out, so a run cut short after the send never repeats it', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const claimedAtSend: boolean[] = [];
    const emailService = {
      sendSubscriptionResumingSoonEmail: vi.fn(async () => {
        claimedAtSend.push(repo.claimed.size === 1);
      }),
    } as unknown as IEmailService;
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    await useCase.execute(NOW);

    expect(claimedAtSend).toEqual([true]);
  });

  it('releases the claim when a send fails, so the next run retries it', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'first@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
      {
        email: 'second@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    const emailService = {
      sendSubscriptionResumingSoonEmail: vi
        .fn()
        .mockRejectedValueOnce(new Error('smtp down'))
        .mockResolvedValue(undefined),
    } as unknown as IEmailService;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const first = await useCase.execute(NOW);
    const second = await useCase.execute(NOW);

    expect(first.count).toBe(1);
    expect(second.count).toBe(1);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).toHaveBeenCalledTimes(3);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).toHaveBeenLastCalledWith(
      'first@example.com',
      expect.any(Date),
      MONTHLY_PRICE
    );
  });

  it('logs the send failure, not the address, when releasing the claim also fails', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'first@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
      {
        email: 'second@example.com',
        linked_email: null,
        payload: makePayload(RESUMES_AT_SECONDS),
      },
    ];
    repo.releaseNotice = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "delete from pause_resume_warnings where subscription_email = 'first@example.com'"
        )
      );
    const emailService = {
      sendSubscriptionResumingSoonEmail: vi
        .fn()
        .mockRejectedValueOnce(new Error('smtp down'))
        .mockResolvedValue(undefined),
    } as unknown as IEmailService;
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const result = await useCase.execute(NOW);

    expect(result.count).toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      '[pause-resume-warnings] failed to send a warning:',
      'smtp down'
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(
      'first@example.com'
    );
  });

  it('skips rows whose payload has no pause_collection', async () => {
    const repo = new FakeRepository();
    repo.rows = [
      {
        email: 'stripe@example.com',
        linked_email: null,
        payload: makePayload(null),
      },
    ];
    const emailService = makeEmailService();
    const useCase = new SendPauseResumeWarningsUseCase(repo, emailService);

    const result = await useCase.execute(NOW);

    expect(result.count).toBe(0);
    expect(
      emailService.sendSubscriptionResumingSoonEmail
    ).not.toHaveBeenCalled();
  });

  it('announces a yearly plan at its yearly amount per year', async () => {
    expect(
      await priceSentFor(
        makePayload(RESUMES_AT_SECONDS, 6400, { interval: 'year' })
      )
    ).toEqual({ amount: '$64.00', interval: 'year' });
  });

  it('logs the billing interval of each warning it sends', async () => {
    const infoLog = vi.spyOn(console, 'info').mockImplementation(() => {});

    await priceSentFor(
      makePayload(RESUMES_AT_SECONDS, 6400, { interval: 'year' })
    );

    expect(infoLog).toHaveBeenCalledWith(
      '[pause-resume-warnings] sent a warning, billing interval: year'
    );
  });

  it('announces a monthly plan at its monthly amount per month', async () => {
    expect(await priceSentFor(makePayload(RESUMES_AT_SECONDS, 799))).toEqual(
      MONTHLY_PRICE
    );
  });

  it.each([
    [null, 'year', 1],
    [799, null, 1],
    [799, 'week', 1],
    [799, 'month', 3],
  ])(
    'passes no price for amount %s every %s %s, so the email names the regular price',
    async (amount, interval, intervalCount) => {
      const payload = JSON.stringify({
        pause_collection: { resumes_at: RESUMES_AT_SECONDS },
        plan: {
          amount,
          currency: 'usd',
          interval,
          interval_count: intervalCount,
        },
      });

      expect(await priceSentFor(payload)).toBeNull();
    }
  );

  it.each([
    [null, 'usd', null],
    [200, 'eur', '€2.00'],
    [6400, 'usd', '$64.00'],
    [500, 'gbp', '£5.00'],
    [9900, 'sek', 'SEK\u00a099.00'],
    [500, 'jpy', '¥500'],
    [5000, 'kwd', null],
    [5000, 'bhd', null],
    [799, null, null],
  ])(
    'formats %s minor units of %s as %s in the plan currency',
    (amountMinor, currency, expected) => {
      expect(formatAmount(amountMinor, currency)).toBe(expected);
    }
  );

  it('passes no price when the plan currency is not a real currency code', async () => {
    expect(
      await priceSentFor(
        makePayload(RESUMES_AT_SECONDS, 799, { currency: 'notacurrency' })
      )
    ).toBeNull();
  });

  it.each([
    [
      'a plan with no currency',
      { plan: { amount: 799, interval: 'month', interval_count: 1 } },
    ],
    ['no plan, as on a multi-item subscription', { plan: null }],
    ['a charge currency other than the plan currency', { currency: 'eur' }],
    ['a quantity above one', { quantity: 2 }],
    ['a discount', { discount: { id: 'di_test' } }],
    ['a discount in the discounts list', { discounts: ['di_test'] }],
    [
      'an amount that is not a number',
      {
        plan: {
          amount: '799',
          currency: 'usd',
          interval: 'month',
          interval_count: 1,
        },
      },
    ],
  ])(
    'passes no price for %s, so the email names the regular price',
    async (_label, overrides) => {
      const payload = JSON.stringify({
        pause_collection: { resumes_at: RESUMES_AT_SECONDS },
        currency: 'usd',
        quantity: 1,
        discount: null,
        discounts: [],
        plan: {
          amount: 799,
          currency: 'usd',
          interval: 'month',
          interval_count: 1,
        },
        ...overrides,
      });

      expect(await priceSentFor(payload)).toBeNull();
    }
  );

  it('still prices a single-unit, undiscounted subscription charged in the plan currency', async () => {
    const payload = JSON.stringify({
      pause_collection: { resumes_at: RESUMES_AT_SECONDS },
      currency: 'usd',
      quantity: 1,
      discount: null,
      discounts: [],
      plan: {
        amount: 799,
        currency: 'usd',
        interval: 'month',
        interval_count: 1,
      },
    });

    expect(await priceSentFor(payload)).toEqual(MONTHLY_PRICE);
  });
});
