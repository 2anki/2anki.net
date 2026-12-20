import { vi, type Mock } from 'vitest';
vi.mock('../../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
}));

import { InMemoryEmojiFeedbackRepository } from '../../data_layer/EmojiFeedbackRepository';
import {
  BusinessMetricsService,
  BusinessMetricsServiceDeps,
  BusinessMetricsResponse,
} from './BusinessMetricsService';
import { InMemoryBusinessMetricsCacheRepository } from '../../data_layer/BusinessMetricsCacheRepository';
import type { BusinessMetricKey } from '../../types/ops/BusinessMetrics';
import { InMemoryCancellationFeedbackRepository } from '../../data_layer/CancellationFeedbackRepository';
import {
  InMemoryUserSignupCountsRepository,
  IUserSignupCountsRepository,
} from '../../data_layer/UsersRepository';
import { InMemorySubscriptionsSourceRepository } from '../../data_layer/SubscriptionsSourceRepository';

interface FakeSubscriptionItem {
  price: {
    unit_amount: number | null;
    recurring: {
      interval: 'day' | 'week' | 'month' | 'year';
      interval_count?: number;
    } | null;
  };
  quantity?: number;
}

interface FakeSubscription {
  id: string;
  status?: 'active' | 'canceled' | 'trialing' | 'past_due' | 'unpaid';
  created?: number;
  canceled_at?: number | null;
  ended_at?: number | null;
  pause_collection?: { behavior: string; resumes_at: number } | null;
  cancellation_details?: { reason: string | null } | null;
  items: { data: FakeSubscriptionItem[] };
}

const monthly = (
  cents: number,
  quantity: number = 1,
  intervalCount: number = 1
): FakeSubscriptionItem => ({
  price: {
    unit_amount: cents,
    recurring: { interval: 'month', interval_count: intervalCount },
  },
  quantity,
});

const yearly = (cents: number, quantity: number = 1): FakeSubscriptionItem => ({
  price: {
    unit_amount: cents,
    recurring: { interval: 'year', interval_count: 1 },
  },
  quantity,
});

const weekly = (cents: number): FakeSubscriptionItem => ({
  price: {
    unit_amount: cents,
    recurring: { interval: 'week', interval_count: 1 },
  },
  quantity: 1,
});

const NOW_ISO = '2026-05-09T14:32:07Z';
const NOW_MS = new Date(NOW_ISO).getTime();
const SECONDS_PER_DAY = 24 * 60 * 60;
const daysAgoEpoch = (days: number): number =>
  Math.floor(NOW_MS / 1000) - days * SECONDS_PER_DAY;

const sub = (
  id: string,
  items: FakeSubscriptionItem[],
  overrides: Partial<FakeSubscription> = {}
): FakeSubscription => ({
  id,
  status: overrides.status ?? 'active',
  created: overrides.created ?? daysAgoEpoch(120),
  canceled_at: overrides.canceled_at ?? null,
  ended_at: overrides.ended_at ?? null,
  pause_collection: overrides.pause_collection ?? null,
  cancellation_details: overrides.cancellation_details ?? null,
  items: { data: items },
});

interface FakeCharge {
  id: string;
  status: string;
  created: number;
  amount: number;
  amount_refunded?: number;
  currency?: string;
  payment_intent: string | null;
}

interface FakeCheckoutSession {
  id: string;
  mode: 'payment' | 'subscription';
  payment_intent: string | null;
  metadata: Record<string, string> | null;
  amount_total: number | null;
  currency?: string;
  currency_conversion?: { amount_total: number; source_currency: string };
}

interface FakeStripeOptions {
  allSubs?: FakeSubscription[];
  charges?: FakeCharge[][];
  sessions?: FakeCheckoutSession[];
  invoices?: Array<{
    id: string;
    status: string;
    attempt_count: number;
    created?: number;
  }>;
}

const buildFakeStripe = (options: FakeStripeOptions = {}) => {
  const invoicesList = vi.fn(async () => ({
    data: options.invoices ?? [],
    has_more: false,
  }));
  const chargePages = options.charges ?? [[]];
  const chargesList = vi.fn(async (params: { starting_after?: string }) => {
    const index =
      params.starting_after == null
        ? 0
        : chargePages.findIndex(
            (page) => page[page.length - 1]?.id === params.starting_after
          ) + 1;
    const data = (chargePages[index] ?? []).map((c) => ({
      amount_refunded: 0,
      currency: 'usd',
      ...c,
    }));
    return { data, has_more: index < chargePages.length - 1 };
  });
  const sessionsList = vi.fn(async () => ({
    data: (options.sessions ?? []).map((session) => ({
      currency: 'usd',
      currency_conversion: null,
      ...session,
    })),
    has_more: false,
  }));
  return {
    invoices: { list: invoicesList },
    charges: { list: chargesList },
    checkout: { sessions: { list: sessionsList } },
  };
};

// Subscriptions now come from the local `subscriptions` table (via the
// repository), not a live Stripe pagination — so the DB-backed money metrics
// can never silently freeze on a Stripe timeout. Tests feed the same fixtures
// through an in-memory source repository.
const buildService = (
  options: FakeStripeOptions = {},
  extraDeps: Partial<BusinessMetricsServiceDeps> = {}
) => {
  const stripe = buildFakeStripe(options);
  const subscriptionsRepository = new InMemorySubscriptionsSourceRepository(
    (options.allSubs ?? []) as unknown[]
  );
  const listSpy = vi.spyOn(subscriptionsRepository, 'listPayloads');
  const service = new BusinessMetricsService({
    stripeFactory: () => stripe as never,
    subscriptionsRepository,
    ...extraDeps,
  });
  return { stripe, service, subscriptionsRepository, listSpy };
};

describe('BusinessMetricsService', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: NOW_MS,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('surfaces 7-day pass sales when a pass-sales repository is injected', async () => {
    const passSalesSince = vi
      .fn()
      .mockResolvedValue({ day_passes: 5, week_passes: 2 });
    const passSalesBetween = vi.fn().mockResolvedValue({
      day_passes: 0,
      week_passes: 0,
      semester_passes: 0,
    });
    const { service } = buildService(
      {},
      { passSalesRepository: { passSalesSince, passSalesBetween } }
    );

    const response = await service.getMetrics();

    expect(response.pass_sales_7d).toEqual({ day_passes: 5, week_passes: 2 });
    const since = passSalesSince.mock.calls[0][0] as Date;
    expect(Date.now() - since.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('computes happy score for 7, 30 and 90 day windows with asks from the events repo', async () => {
    const emoji = new InMemoryEmojiFeedbackRepository();
    for (let i = 0; i < 12; i += 1) {
      await emoji.insert({
        rating: 5,
        comment: null,
        page: 'downloads/deck_done',
        email: null,
      });
    }
    for (let i = 0; i < 3; i += 1) {
      await emoji.insert({
        rating: 1,
        comment: null,
        page: 'downloads/deck_done',
        email: null,
      });
    }
    const countDistinctAsks = vi.fn(async (name: string, since: Date) => {
      expect(name).toBe('happy_score_ask_shown');
      const days = Math.round((NOW_MS - since.getTime()) / 86_400_000);
      return days * 10;
    });
    const { service } = buildService(
      {},
      {
        emojiFeedbackRepository: emoji,
        happyScoreAskRepository: {
          countDistinctAsks,
          firstEventAt: async () => null,
        },
      }
    );

    const response = await service.getMetrics();

    expect(response.happy_score).toEqual([
      expect.objectContaining({
        window: '7d',
        love: 12,
        low: 3,
        n: 15,
        score_pct: 80,
        asks: 70,
        response_rate_pct: 21.4,
      }),
      expect.objectContaining({ window: '30d', asks: 300, score_pct: 80 }),
      expect.objectContaining({ window: '90d', asks: 900, score_pct: 80 }),
    ]);
  });

  it('leaves upload-widget ratings out of the happy score', async () => {
    const emoji = new InMemoryEmojiFeedbackRepository();
    for (let i = 0; i < 10; i += 1) {
      await emoji.insert({
        rating: 5,
        comment: null,
        page: 'downloads/deck_done',
        email: null,
      });
    }
    for (let i = 0; i < 5; i += 1) {
      await emoji.insert({
        rating: 1,
        comment: null,
        page: '/upload',
        email: null,
      });
    }
    const { service } = buildService({}, { emojiFeedbackRepository: emoji });

    const response = await service.getMetrics();

    expect(response.happy_score?.[0]).toEqual(
      expect.objectContaining({ love: 10, low: 0, score_pct: 100 })
    );
  });

  it('starts every window at the first recorded ask', async () => {
    const firstAsk = new Date(NOW_MS - 3 * 86_400_000);
    const countDistinctAsks = vi.fn(async () => 4);
    const countByRating = vi.fn(async () => []);
    const { service } = buildService(
      {},
      {
        emojiFeedbackRepository: {
          ...new InMemoryEmojiFeedbackRepository(),
          countByRating,
        } as never,
        happyScoreAskRepository: {
          countDistinctAsks,
          firstEventAt: async () => firstAsk,
        },
      }
    );

    await service.getMetrics();

    expect(countByRating).toHaveBeenCalledWith(firstAsk, 'downloads/deck_done');
    expect(countDistinctAsks).toHaveBeenCalledWith(
      'happy_score_ask_shown',
      firstAsk
    );
  });

  it('reports happy score windows with unknown asks when no events repo is injected', async () => {
    const { service } = buildService();
    const response = await service.getMetrics();
    expect(response.happy_score).toEqual([
      expect.objectContaining({
        window: '7d',
        n: 0,
        score_pct: null,
        asks: null,
      }),
      expect.objectContaining({ window: '30d', asks: null }),
      expect.objectContaining({ window: '90d', asks: null }),
    ]);
  });

  it('returns null pass sales without a repository', async () => {
    const { service } = buildService();
    const response = await service.getMetrics();
    expect(response.pass_sales_7d).toBeNull();
    expect(response.pass_sales_prior_28d).toBeNull();
  });

  it('reads pass sales for the 28 days before the 7-day window as its baseline', async () => {
    const passSalesBetween = vi.fn().mockResolvedValue({
      day_passes: 30,
      week_passes: 12,
      semester_passes: 6,
    });
    const { service } = buildService(
      {},
      {
        passSalesRepository: {
          passSalesSince: vi.fn().mockResolvedValue({
            day_passes: 0,
            week_passes: 0,
            semester_passes: 0,
          }),
          passSalesBetween,
        },
      }
    );

    const response = await service.getMetrics();

    expect(response.pass_sales_prior_28d).toEqual({
      day_passes: 30,
      week_passes: 12,
      semester_passes: 6,
    });
    const [start, end] = passSalesBetween.mock.calls[0] as [Date, Date];
    expect(Date.now() - start.getTime()).toBe(35 * SECONDS_PER_DAY * 1000);
    expect(Date.now() - end.getTime()).toBe(7 * SECONDS_PER_DAY * 1000);
  });

  it('returns the full response shape on first call', async () => {
    const { service } = buildService({
      allSubs: [
        sub('sub_1', [monthly(2000)], { created: daysAgoEpoch(60) }),
        sub('sub_2', [monthly(2820)], { created: daysAgoEpoch(45) }),
        sub('sub_new1', [monthly(312_00)], { created: daysAgoEpoch(2) }),
        ...Array.from({ length: 10 }).map((_, i) =>
          sub(`sub_n_${i}`, [monthly(1000)], { created: daysAgoEpoch(3) })
        ),
        ...Array.from({ length: 4 }).map((_, i) =>
          sub(`sub_c_${i}`, [monthly(500)], {
            created: daysAgoEpoch(60),
            canceled_at: daysAgoEpoch(5),
            ended_at: daysAgoEpoch(5),
            status: 'canceled',
          })
        ),
      ],
      invoices: [
        {
          id: 'inv_1',
          status: 'open',
          attempt_count: 1,
          created: daysAgoEpoch(1),
        },
        {
          id: 'inv_2',
          status: 'open',
          attempt_count: 1,
          created: daysAgoEpoch(2),
        },
        {
          id: 'inv_3',
          status: 'open',
          attempt_count: 1,
          created: daysAgoEpoch(3),
        },
        {
          id: 'inv_4',
          status: 'open',
          attempt_count: 1,
          created: daysAgoEpoch(6),
        },
        {
          id: 'inv_paid',
          status: 'paid',
          attempt_count: 0,
          created: daysAgoEpoch(1),
        },
      ],
    });

    const result: BusinessMetricsResponse = await service.getMetrics();

    expect(result.mrr_usd).toBeCloseTo(20 + 28.2 + 312 + 10 * 10, 5);
    expect(result.active_paying_subs).toBe(13);
    expect(result.net_new_mrr_mtd_usd).toBeGreaterThan(0);
    expect(result.new_paid_conversions_7d).toBe(11);
    expect(result.churn_30d_pct).toBeCloseTo((4 / 13) * 100, 5);
    expect(result.failed_payments_7d).toBe(4);
    expect(result.as_of).toBe('2026-05-09T14:32:07.000Z');
    expect(result.cache_age_seconds).toBe(0);
    expect(result.errors).toBeUndefined();
    expect(result.mrr_timeseries).toHaveLength(90);
    expect(result.active_subs_timeseries).toHaveLength(90);
    expect(result.conversions_vs_churn_weekly).toHaveLength(12);
    expect(result.failed_payments_weekly).toHaveLength(12);
  });

  describe('sales_monthly', () => {
    const thisMonth = Math.floor(Date.UTC(2026, 4, 2) / 1000);
    const lastMonth = Math.floor(Date.UTC(2026, 3, 20) / 1000);

    it('counts subscriptions, passes and credit packs that came in, across pages', async () => {
      const { service, stripe } = buildService({
        charges: [
          [
            {
              id: 'ch_sub',
              status: 'succeeded',
              created: thisMonth,
              amount: 799,
              payment_intent: 'pi_invoice',
            },
            {
              id: 'ch_pass',
              status: 'succeeded',
              created: thisMonth,
              amount: 2700,
              currency: 'eur',
              payment_intent: 'pi_pass',
            },
          ],
          [
            {
              id: 'ch_credit',
              status: 'succeeded',
              created: thisMonth,
              amount: 500,
              payment_intent: 'pi_credit',
            },
            {
              id: 'ch_failed',
              status: 'failed',
              created: thisMonth,
              amount: 2900,
              payment_intent: 'pi_failed',
            },
            {
              id: 'ch_last_month',
              status: 'succeeded',
              created: lastMonth,
              amount: 600,
              payment_intent: 'pi_day',
            },
          ],
        ],
        sessions: [
          {
            id: 'cs_pass',
            mode: 'payment',
            payment_intent: 'pi_pass',
            metadata: { pass_kind: '120d' },
            amount_total: 2700,
            currency: 'eur',
            currency_conversion: { amount_total: 2900, source_currency: 'usd' },
          },
          {
            id: 'cs_day',
            mode: 'payment',
            payment_intent: 'pi_day',
            metadata: { pass_kind: '24h', pass_anonymous: '1' },
            amount_total: 600,
          },
          {
            id: 'cs_credit',
            mode: 'payment',
            payment_intent: 'pi_credit',
            metadata: { credit_pack: '1' },
            amount_total: 500,
          },
          {
            id: 'cs_sub',
            mode: 'subscription',
            payment_intent: null,
            metadata: {},
            amount_total: 799,
          },
        ],
      });

      const result = await service.getMetrics();

      expect(result.errors).toBeUndefined();
      expect(result.sales_monthly?.this_month.by_currency).toEqual([
        {
          currency: 'usd',
          subscriptions_cents: 799,
          passes_cents: 2900,
          credit_packs_cents: 500,
          other_cents: 0,
          total_cents: 4199,
          charges: 3,
        },
      ]);
      expect(result.sales_monthly?.last_month.by_currency).toEqual([
        expect.objectContaining({ passes_cents: 600, total_cents: 600 }),
      ]);
      expect(stripe.charges.list).toHaveBeenCalledTimes(2);
      expect(stripe.charges.list).toHaveBeenCalledWith(
        expect.objectContaining({
          created: { gte: Math.floor(Date.UTC(2026, 3, 1) / 1000) },
        })
      );
      expect(stripe.checkout.sessions.list).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'complete',
          created: { gte: Math.floor(Date.UTC(2026, 2, 31) / 1000) },
        })
      );
    });

    const oneSale = (amount: number) => ({
      charges: [
        [
          {
            id: 'ch_1',
            status: 'succeeded',
            created: thisMonth,
            amount,
            payment_intent: 'pi_invoice',
          },
        ],
      ],
    });

    it('serves sales from the cache inside the TTL without calling Stripe', async () => {
      const { service, stripe } = buildService(oneSale(799));

      await service.getMetrics();
      vi.advanceTimersByTime(10 * 60 * 1000);
      const second = await service.getMetrics();

      expect(stripe.charges.list).toHaveBeenCalledTimes(1);
      expect(stripe.checkout.sessions.list).toHaveBeenCalledTimes(1);
      expect(second.sales_monthly?.this_month.by_currency[0].total_cents).toBe(
        799
      );
    });

    it('serves stale sales at once and refreshes them in the background', async () => {
      const { service, stripe } = buildService(oneSale(799));

      await service.getMetrics();
      vi.advanceTimersByTime(16 * 60 * 1000);
      stripe.charges.list.mockResolvedValueOnce({
        data: [
          {
            id: 'ch_2',
            status: 'succeeded',
            created: thisMonth,
            amount: 2900,
            amount_refunded: 0,
            currency: 'usd',
            payment_intent: 'pi_invoice',
          },
        ],
        has_more: false,
      });
      const stale = await service.getMetrics();
      await service.waitForInflightSalesRefresh();
      const fresh = await service.getMetrics();

      expect(stale.sales_monthly?.this_month.by_currency[0].total_cents).toBe(
        799
      );
      expect(stale.cache_age_seconds).toBe(16 * 60);
      expect(fresh.sales_monthly?.this_month.by_currency[0].total_cents).toBe(
        2900
      );
      expect(stripe.charges.list).toHaveBeenCalledTimes(2);
    });

    it('keeps serving the last sales figure when a background refresh fails', async () => {
      const { service, stripe } = buildService(oneSale(799));
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await service.getMetrics();
      vi.advanceTimersByTime(16 * 60 * 1000);
      stripe.charges.list.mockRejectedValueOnce(new Error('stripe down'));
      await service.getMetrics();
      await service.waitForInflightSalesRefresh();
      const after = await service.getMetrics();

      expect(after.sales_monthly?.this_month.by_currency[0].total_cents).toBe(
        799
      );
      expect(consoleError).toHaveBeenCalledWith(
        '[ops] sales background refresh failed:',
        'stripe down'
      );
      consoleError.mockRestore();
    });

    it('fetches once for concurrent cold requests', async () => {
      const { service, stripe } = buildService(oneSale(799));

      const [first, second] = await Promise.all([
        service.getMetrics(),
        service.getMetrics(),
      ]);

      expect(stripe.charges.list).toHaveBeenCalledTimes(1);
      expect(first.sales_monthly).toEqual(second.sales_monthly);
    });

    it('treats a row cached last month as missing after a restart on the 1st', async () => {
      const sharedCache = new InMemoryBusinessMetricsCacheRepository();
      const { service: before } = buildService(oneSale(799), {
        cacheRepository: sharedCache,
      });
      vi.setSystemTime(new Date('2026-04-30T23:50:00Z'));
      await before.getMetrics();

      vi.setSystemTime(new Date('2026-05-01T00:10:00Z'));
      const { service: after, stripe } = buildService(oneSale(799), {
        cacheRepository: sharedCache,
      });
      const result = await after.getMetrics();

      expect(stripe.charges.list).toHaveBeenCalledTimes(1);
      expect(result.sales_monthly?.this_month.start).toBe(
        '2026-05-01T00:00:00.000Z'
      );
    });

    it('does not cache a failed cold fetch, so the next request tries again', async () => {
      const { service, stripe } = buildService(oneSale(799));
      stripe.charges.list.mockRejectedValueOnce(new Error('stripe down'));

      const failed = await service.getMetrics();
      const retried = await service.getMetrics();

      expect(failed.sales_monthly).toBeNull();
      expect(retried.sales_monthly?.this_month.by_currency[0].total_cents).toBe(
        799
      );
      expect(retried.errors).toBeUndefined();
    });

    it('reports a Stripe failure on sales alone and keeps MRR', async () => {
      const { service, stripe } = buildService({
        allSubs: [sub('sub_1', [monthly(2000)])],
      });
      stripe.charges.list.mockRejectedValueOnce(new Error('stripe down'));

      const result = await service.getMetrics();

      expect(result.sales_monthly).toBeNull();
      expect(result.mrr_usd).toBeCloseTo(20, 5);
      expect(result.errors).toEqual([
        { metric: 'sales_monthly', message: 'stripe down' },
      ]);
    });
  });

  it('excludes paused subscriptions from active count, MRR, and churn', async () => {
    const futureResume = daysAgoEpoch(-60);
    const { service } = buildService({
      allSubs: [
        sub('sub_active', [monthly(2000)], { created: daysAgoEpoch(90) }),
        sub('sub_paused', [monthly(2000)], {
          created: daysAgoEpoch(90),
          status: 'active',
          pause_collection: { behavior: 'void', resumes_at: futureResume },
        }),
        sub('sub_churned', [monthly(2000)], {
          created: daysAgoEpoch(90),
          canceled_at: daysAgoEpoch(5),
          ended_at: daysAgoEpoch(5),
          status: 'canceled',
        }),
      ],
    });

    const result = await service.getMetrics();

    expect(result.active_paying_subs).toBe(1);
    expect(result.mrr_usd).toBeCloseTo(20, 5);
    expect(result.churn_30d_pct).toBeCloseTo((1 / 1) * 100, 5);
  });

  it('breaks 30d churn down by ended/scheduled, reason, tier, and two baselines', async () => {
    const requested = { reason: 'cancellation_requested' };
    const { service } = buildService({
      allSubs: [
        sub('pro_active', [monthly(799)]),
        sub('pro_ended', [monthly(799)], {
          status: 'canceled',
          canceled_at: daysAgoEpoch(5),
          ended_at: daysAgoEpoch(5),
          cancellation_details: requested,
        }),
        sub('pro_scheduled', [monthly(799)], {
          status: 'active',
          canceled_at: daysAgoEpoch(3),
          ended_at: null,
          cancellation_details: requested,
        }),
        sub('cheap_card_failed', [monthly(200)], {
          status: 'canceled',
          canceled_at: daysAgoEpoch(10),
          ended_at: daysAgoEpoch(10),
          cancellation_details: { reason: 'payment_failed' },
        }),
        sub('cheap_active', [monthly(200)]),
        sub('cheap_trailing', [monthly(200)], {
          status: 'canceled',
          canceled_at: daysAgoEpoch(60),
          ended_at: daysAgoEpoch(60),
          cancellation_details: requested,
        }),
        sub('old_last_year_churn', [monthly(200)], {
          created: daysAgoEpoch(500),
          status: 'canceled',
          canceled_at: daysAgoEpoch(370),
          ended_at: daysAgoEpoch(370),
          cancellation_details: requested,
        }),
        sub('old_still_active', [monthly(200)], { created: daysAgoEpoch(500) }),
      ],
    });

    const result = await service.getMetrics();
    const breakdown = result.churn_30d_breakdown!;

    expect(breakdown.churned).toBe(2);
    expect(breakdown.ended).toBe(2);
    expect(breakdown.scheduled).toBe(1);
    expect(breakdown.voluntary).toBe(1);
    expect(breakdown.payment_failed).toBe(1);
    expect(breakdown.by_tier).toEqual([
      { tier: '$7.99/mo', churned: 1, active: 2 },
      { tier: '$2/mo', churned: 1, active: 2 },
    ]);
    // One cancel in the 90 days before this window, over the 6 subs that
    // were active when the window opened: (1/3) / 6.
    expect(breakdown.trailing_90d_avg_pct).toBeCloseTo((1 / 3 / 6) * 100, 5);
    // Same 30-day window a year ago: one cancel, one sub active at its end.
    expect(breakdown.same_period_last_year_pct).toBeCloseTo(100, 5);
    // Two ended over the four still subscribed, the running cancel included.
    expect(result.churn_30d_pct).toBeCloseTo((2 / 4) * 100, 5);
  });

  it('dates churn by ended_at, so a pending cancellation is scheduled and not yet churned', async () => {
    const oneWeek = 7 * SECONDS_PER_DAY;
    const { service } = buildService({
      allSubs: [
        sub('steady', [monthly(799)], { created: daysAgoEpoch(200) }),
        sub('pending', [monthly(799)], {
          created: daysAgoEpoch(200),
          status: 'active',
          canceled_at: daysAgoEpoch(2),
          ended_at: null,
        }),
        sub('ended_late', [monthly(799)], {
          created: daysAgoEpoch(200),
          status: 'canceled',
          canceled_at: daysAgoEpoch(2) - 4 * oneWeek,
          ended_at: daysAgoEpoch(2),
        }),
      ],
    });

    const result = await service.getMetrics();
    const breakdown = result.churn_30d_breakdown!;
    const weekly = result.conversions_vs_churn_weekly!;
    const last = weekly[weekly.length - 1];
    const prev = weekly[weekly.length - 2];

    expect(breakdown.churned).toBe(1);
    expect(breakdown.ended).toBe(1);
    expect(breakdown.scheduled).toBe(1);
    // The running cancel still pays, so it stays in the base: 1 ended / 2.
    expect(result.churn_30d_pct).toBeCloseTo(50, 5);
    expect(weekly.reduce((acc, w) => acc + w.churned, 0)).toBe(1);
    expect(last.churned + prev.churned).toBe(1);
  });

  it('keeps a cancel still running in the 90-day average base and out of its churn', async () => {
    const { service } = buildService({
      allSubs: [
        sub('steady', [monthly(799)], { created: daysAgoEpoch(200) }),
        sub('long_running_cancel', [monthly(799)], {
          created: daysAgoEpoch(200),
          status: 'active',
          canceled_at: daysAgoEpoch(60),
          ended_at: null,
        }),
        sub('ended_in_trailing', [monthly(799)], {
          created: daysAgoEpoch(200),
          status: 'canceled',
          canceled_at: daysAgoEpoch(70),
          ended_at: daysAgoEpoch(50),
        }),
      ],
    });

    const result = await service.getMetrics();
    const breakdown = result.churn_30d_breakdown!;

    // One ended in the 90 days before the window, over the two still
    // subscribed when it opened (steady and the running cancel): (1/3) / 2.
    expect(breakdown.trailing_90d_avg_pct).toBeCloseTo((1 / 3 / 2) * 100, 5);
    expect(breakdown.churned).toBe(0);
    expect(result.churn_30d_pct).toBe(0);
  });

  it('reports null baselines when no subscription existed then', async () => {
    const { service } = buildService({
      allSubs: [sub('only', [monthly(799)], { created: daysAgoEpoch(10) })],
    });

    const result = await service.getMetrics();

    expect(result.churn_30d_breakdown).toEqual({
      churned: 0,
      ended: 0,
      scheduled: 0,
      voluntary: 0,
      payment_failed: 0,
      trailing_90d_avg_pct: null,
      same_period_last_year_pct: null,
      by_tier: [{ tier: '$7.99/mo', churned: 0, active: 1 }],
    });
  });

  it('serves cached values within 15 minutes', async () => {
    const { stripe, service, listSpy } = buildService({
      allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
    });

    await service.getMetrics();
    vi.advanceTimersByTime(10 * 60 * 1000);
    const second = await service.getMetrics();

    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(stripe.invoices.list).toHaveBeenCalledTimes(1);
    expect(second.cache_age_seconds).toBe(10 * 60);
  });

  it('reuses a shared cache repository across service instances (survives restart)', async () => {
    const sharedCache = new InMemoryBusinessMetricsCacheRepository();

    const { service: first } = buildService(
      {
        allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
      },
      { cacheRepository: sharedCache }
    );
    await first.getMetrics();

    const { service: second, listSpy: secondSpy } = buildService(
      {
        allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
      },
      { cacheRepository: sharedCache }
    );
    const result = await second.getMetrics();

    expect(secondSpy).not.toHaveBeenCalled();
    expect(result.mrr_usd).toBeCloseTo(10, 5);
    expect(result.cache_age_seconds).toBe(0);
  });

  it('refetches metrics after cache expires', async () => {
    const { stripe, service, listSpy } = buildService({
      allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
    });

    await service.getMetrics();
    vi.advanceTimersByTime(16 * 60 * 1000);
    await service.getMetrics();

    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(stripe.invoices.list).toHaveBeenCalledTimes(2);
  });

  it('normalizes yearly and weekly subs into monthly MRR', async () => {
    const { service } = buildService({
      allSubs: [
        sub('sub_year', [yearly(120_00)], { created: daysAgoEpoch(60) }),
        sub('sub_week', [weekly(1000)], { created: daysAgoEpoch(60) }),
      ],
    });

    const result = await service.getMetrics();
    const expectedYearly = 12000 / 12;
    const expectedWeekly = 1000 * 4.33;
    const expectedUsd = (expectedYearly + expectedWeekly) / 100;
    expect(result.mrr_usd).toBeCloseTo(expectedUsd, 5);
    expect(result.active_paying_subs).toBe(2);
  });

  it('excludes trialing subscriptions from MRR and active count', async () => {
    const { service } = buildService({
      allSubs: [
        sub('sub_active', [monthly(1500)], { created: daysAgoEpoch(60) }),
        sub('sub_trialing', [monthly(99_99)], {
          created: daysAgoEpoch(60),
          status: 'trialing',
        }),
      ],
    });

    const result = await service.getMetrics();
    expect(result.active_paying_subs).toBe(1);
    expect(result.mrr_usd).toBeCloseTo(15, 5);
  });

  it.each(['past_due', 'unpaid'] as const)(
    'leaves a subscription in %s out of MRR',
    async (status) => {
      const { service } = buildService({
        allSubs: [
          sub('sub_active', [monthly(1500)], { created: daysAgoEpoch(60) }),
          sub('sub_behind', [monthly(4000)], {
            created: daysAgoEpoch(60),
            status,
          }),
        ],
      });

      const result = await service.getMetrics();
      expect(result.mrr_usd).toBeCloseTo(15, 5);
    }
  );

  it.each(['past_due', 'unpaid'] as const)(
    'keeps a subscription in %s in the subscriber count, churn and the MRR chart',
    async (status) => {
      const { service } = buildService({
        allSubs: [
          sub('sub_active', [monthly(1500)], { created: daysAgoEpoch(60) }),
          sub('sub_behind', [monthly(4000)], {
            created: daysAgoEpoch(60),
            status,
          }),
          sub('sub_gone', [monthly(1000)], {
            created: daysAgoEpoch(90),
            status: 'canceled',
            ended_at: daysAgoEpoch(5),
          }),
        ],
      });

      const result = await service.getMetrics();
      const today = new Date(NOW_MS);
      today.setUTCHours(0, 0, 0, 0);
      const todayIso = today.toISOString().slice(0, 10);
      const mrrToday = result.mrr_timeseries!.find((p) => p.t === todayIso);
      const activeByTier = result.churn_30d_breakdown!.by_tier.reduce(
        (sum, point) => sum + point.active,
        0
      );

      expect(result.active_paying_subs).toBe(2);
      expect(result.churn_30d_pct).toBeCloseTo(50, 5);
      expect(activeByTier).toBe(2);
      expect(mrrToday?.mrr_usd).toBeCloseTo(55, 5);
    }
  );

  it('sums MRR across multiple items in one subscription', async () => {
    const { service } = buildService({
      allSubs: [
        sub('sub_multi', [monthly(1000, 2), monthly(500)], {
          created: daysAgoEpoch(60),
        }),
      ],
    });

    const result = await service.getMetrics();
    expect(result.mrr_usd).toBeCloseTo(25, 5);
    expect(result.active_paying_subs).toBe(1);
  });

  it('reads the subscriptions source once for all sub-derived metrics', async () => {
    const { service, listSpy } = buildService({
      allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
    });

    await service.getMetrics();

    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('returns null and reports the metric in errors on partial failure', async () => {
    const { stripe, service } = buildService({
      allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
    });
    (stripe.invoices.list as Mock).mockRejectedValueOnce(
      new Error('stripe boom')
    );

    const result = await service.getMetrics();

    expect(result.failed_payments_7d).toBeNull();
    expect(result.failed_payments_weekly).toBeNull();
    expect(result.mrr_usd).toBeCloseTo(10, 5);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'failed_payments_7d',
          message: 'stripe boom',
        }),
      ])
    );
  });

  it('counts only open invoices with attempts as failed payments', async () => {
    const { service } = buildService({
      invoices: [
        {
          id: 'inv_open_attempts',
          status: 'open',
          attempt_count: 2,
          created: daysAgoEpoch(1),
        },
        {
          id: 'inv_open_no_attempt',
          status: 'open',
          attempt_count: 0,
          created: daysAgoEpoch(1),
        },
        {
          id: 'inv_paid',
          status: 'paid',
          attempt_count: 3,
          created: daysAgoEpoch(1),
        },
        {
          id: 'inv_void',
          status: 'void',
          attempt_count: 1,
          created: daysAgoEpoch(1),
        },
      ],
    });

    const result = await service.getMetrics();
    expect(result.failed_payments_7d).toBe(1);
  });

  describe('time-series', () => {
    it('mrr_timeseries reflects the active-on-day rule', async () => {
      const createdLongAgo = daysAgoEpoch(80);
      const canceledRecently = daysAgoEpoch(10);
      const { service } = buildService({
        allSubs: [
          sub('sub_long', [monthly(1000)], {
            created: createdLongAgo,
            canceled_at: canceledRecently,
            ended_at: canceledRecently,
            status: 'canceled',
          }),
          sub('sub_active', [monthly(2000)], {
            created: daysAgoEpoch(20),
          }),
        ],
      });

      const result = await service.getMetrics();
      const series = result.mrr_timeseries!;
      expect(series).toHaveLength(90);

      const findDay = (daysBack: number) => {
        const target = new Date(NOW_MS);
        target.setUTCHours(0, 0, 0, 0);
        target.setUTCDate(target.getUTCDate() - daysBack);
        const iso = target.toISOString().slice(0, 10);
        return series.find((p) => p.t === iso);
      };

      expect(findDay(70)?.mrr_usd).toBeCloseTo(10, 5);
      expect(findDay(15)?.mrr_usd).toBeCloseTo(30, 5);
      expect(findDay(5)?.mrr_usd).toBeCloseTo(20, 5);
      expect(findDay(89)?.mrr_usd).toBe(0);
    });

    it('active_subs_timeseries trajectory matches creates/cancels', async () => {
      const { service } = buildService({
        allSubs: [
          sub('sub_a', [monthly(1000)], {
            created: daysAgoEpoch(40),
            canceled_at: daysAgoEpoch(10),
            ended_at: daysAgoEpoch(10),
            status: 'canceled',
          }),
          sub('sub_b', [monthly(1000)], {
            created: daysAgoEpoch(20),
          }),
        ],
      });

      const result = await service.getMetrics();
      const series = result.active_subs_timeseries!;
      const findDay = (daysBack: number) => {
        const target = new Date(NOW_MS);
        target.setUTCHours(0, 0, 0, 0);
        target.setUTCDate(target.getUTCDate() - daysBack);
        const iso = target.toISOString().slice(0, 10);
        return series.find((p) => p.t === iso);
      };

      expect(findDay(50)?.active_paying_subs).toBe(0);
      expect(findDay(30)?.active_paying_subs).toBe(1);
      expect(findDay(15)?.active_paying_subs).toBe(2);
      expect(findDay(5)?.active_paying_subs).toBe(1);
    });

    it('excludes a paused subscription from the today point of both series', async () => {
      const { service } = buildService({
        allSubs: [
          sub('sub_active', [monthly(1000)], { created: daysAgoEpoch(90) }),
          sub('sub_paused', [monthly(2000)], {
            created: daysAgoEpoch(90),
            status: 'active',
            pause_collection: {
              behavior: 'void',
              resumes_at: daysAgoEpoch(-60),
            },
          }),
        ],
      });

      const result = await service.getMetrics();
      const target = new Date(NOW_MS);
      target.setUTCHours(0, 0, 0, 0);
      const todayIso = target.toISOString().slice(0, 10);
      const mrrToday = result.mrr_timeseries!.find((p) => p.t === todayIso);
      const activeToday = result.active_subs_timeseries!.find(
        (p) => p.t === todayIso
      );

      expect(result.mrr_usd).toBeCloseTo(10, 5);
      expect(result.active_paying_subs).toBe(1);
      expect(mrrToday?.mrr_usd).toBeCloseTo(10, 5);
      expect(activeToday?.active_paying_subs).toBe(1);
    });

    it('counts only ended subscriptions as weekly churn and lists running cancels as scheduled', async () => {
      const { service } = buildService({
        allSubs: [
          sub('sub_ended', [monthly(500)], {
            canceled_at: daysAgoEpoch(8),
            ended_at: daysAgoEpoch(8),
            status: 'canceled',
          }),
          sub('sub_pending', [monthly(500)], {
            canceled_at: daysAgoEpoch(8),
            ended_at: null,
            status: 'active',
          }),
        ],
      });

      const result = await service.getMetrics();
      const lastCompleteWeek = result.conversions_vs_churn_weekly!.find(
        (point) => point.week === '2026-04-27'
      );

      expect(lastCompleteWeek).toEqual({
        week: '2026-04-27',
        new_paying: 0,
        churned: 1,
        ended: 1,
        scheduled: 1,
      });
    });

    it('counts paying subscriptions created in the 28 days before the 7-day window', async () => {
      const { service } = buildService({
        allSubs: [
          sub('sub_this_week', [monthly(500)], { created: daysAgoEpoch(3) }),
          sub('sub_prior_a', [monthly(500)], { created: daysAgoEpoch(10) }),
          sub('sub_prior_b', [monthly(500)], { created: daysAgoEpoch(30) }),
          sub('sub_prior_trial', [monthly(500)], {
            created: daysAgoEpoch(12),
            status: 'trialing',
          }),
          sub('sub_too_old', [monthly(500)], { created: daysAgoEpoch(40) }),
        ],
      });

      const result = await service.getMetrics();

      expect(result.new_paid_conversions_7d).toBe(1);
      expect(result.new_paid_conversions_prior_28d).toBe(2);
    });

    it('conversions_vs_churn_weekly bins by ISO week', async () => {
      const oneWeek = 7 * SECONDS_PER_DAY;
      const { service } = buildService({
        allSubs: [
          sub('sub_w0_a', [monthly(500)], {
            created: daysAgoEpoch(2),
          }),
          sub('sub_w0_b', [monthly(500)], {
            created: daysAgoEpoch(3),
          }),
          sub('sub_w1', [monthly(500)], {
            created: daysAgoEpoch(2) - oneWeek,
          }),
          sub('sub_churn_w0', [monthly(500)], {
            created: daysAgoEpoch(120),
            canceled_at: daysAgoEpoch(2),
            ended_at: daysAgoEpoch(2),
            status: 'canceled',
          }),
          sub('sub_trialing_w0', [monthly(500)], {
            created: daysAgoEpoch(2),
            status: 'trialing',
          }),
        ],
      });

      const result = await service.getMetrics();
      const weekly = result.conversions_vs_churn_weekly!;
      expect(weekly).toHaveLength(12);

      const totalNew = weekly.reduce((acc, w) => acc + w.new_paying, 0);
      const totalChurned = weekly.reduce((acc, w) => acc + w.churned, 0);
      expect(totalNew).toBe(3);
      expect(totalChurned).toBe(1);

      const last = weekly[weekly.length - 1];
      const prev = weekly[weekly.length - 2];
      expect(last.new_paying + prev.new_paying).toBe(3);
      expect(last.churned + prev.churned).toBe(1);
    });

    it('failed_payments_weekly bins invoices by ISO week of created', async () => {
      const { service } = buildService({
        invoices: [
          {
            id: 'i1',
            status: 'open',
            attempt_count: 1,
            created: daysAgoEpoch(1),
          },
          {
            id: 'i2',
            status: 'open',
            attempt_count: 2,
            created: daysAgoEpoch(2),
          },
          {
            id: 'i3',
            status: 'open',
            attempt_count: 1,
            created: daysAgoEpoch(10),
          },
          {
            id: 'i_paid',
            status: 'paid',
            attempt_count: 1,
            created: daysAgoEpoch(2),
          },
        ],
      });

      const result = await service.getMetrics();
      const weekly = result.failed_payments_weekly!;
      expect(weekly).toHaveLength(12);
      const total = weekly.reduce((acc, w) => acc + w.count, 0);
      expect(total).toBe(3);
    });

    it('caches time-series — second call within 15 min does not refetch', async () => {
      const { stripe, service, listSpy } = buildService({
        allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
        invoices: [
          {
            id: 'i1',
            status: 'open',
            attempt_count: 1,
            created: daysAgoEpoch(1),
          },
        ],
      });

      const first = await service.getMetrics();
      vi.advanceTimersByTime(10 * 60 * 1000);
      const second = await service.getMetrics();

      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(stripe.invoices.list).toHaveBeenCalledTimes(1);
      expect(second.mrr_timeseries).toEqual(first.mrr_timeseries);
      expect(second.failed_payments_weekly).toEqual(
        first.failed_payments_weekly
      );
    });
  });

  describe('source-data cache (subs/invoices)', () => {
    it('caches subs and invoices as source-data entries, not per-metric', async () => {
      const cache = new InMemoryBusinessMetricsCacheRepository();
      const { service } = buildService(
        {
          allSubs: [
            sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) }),
          ],
          invoices: [
            {
              id: 'inv_1',
              status: 'open',
              attempt_count: 1,
              created: daysAgoEpoch(1),
            },
          ],
        },
        { cacheRepository: cache }
      );

      await service.getMetrics();

      const cached = await cache.loadAll();
      const keys = cached.map((e) => e.key).sort();
      expect(keys).toEqual(
        expect.arrayContaining(['_stripe_subs', '_stripe_invoices'])
      );
      // None of the source-derived per-metric keys should be cached anymore
      expect(keys).not.toContain('mrr_usd');
      expect(keys).not.toContain('failed_payments_7d');
    });

    it('serves stale cache immediately and refreshes in the background', async () => {
      const { service, listSpy } = buildService({
        allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
      });

      await service.getMetrics();
      expect(listSpy).toHaveBeenCalledTimes(1);

      // Past TTL — second call should NOT block but should kick a background refresh
      vi.advanceTimersByTime(16 * 60 * 1000);
      const second = await service.getMetrics();
      // Stale data returned immediately; cache_age_seconds reflects the staleness
      expect(second.mrr_usd).toBeCloseTo(10, 5);
      expect(second.cache_age_seconds).toBeGreaterThanOrEqual(16 * 60);

      // The background refresh should have started (source read a second time)
      await service.waitForInflightRefresh();
      expect(listSpy).toHaveBeenCalledTimes(2);
    });

    it('single-flights concurrent refreshes (one source read, not two)', async () => {
      const { stripe, service, listSpy } = buildService({
        allSubs: [sub('sub_1', [monthly(1000)], { created: daysAgoEpoch(60) })],
      });

      const [a, b] = await Promise.all([
        service.getMetrics(),
        service.getMetrics(),
      ]);

      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(stripe.invoices.list).toHaveBeenCalledTimes(1);
      expect(a.mrr_usd).toBe(b.mrr_usd);
    });

    it('cold start with the subscriptions source failing still returns invoice-derived metrics', async () => {
      const subscriptionsRepository =
        new InMemorySubscriptionsSourceRepository();
      vi.spyOn(subscriptionsRepository, 'listPayloads').mockRejectedValueOnce(
        new Error('subs boom')
      );
      const { service } = buildService(
        {
          invoices: [
            {
              id: 'inv_1',
              status: 'open',
              attempt_count: 1,
              created: daysAgoEpoch(1),
            },
          ],
        },
        { subscriptionsRepository }
      );

      const result = await service.getMetrics();

      expect(result.mrr_usd).toBeNull();
      expect(result.active_paying_subs).toBeNull();
      expect(result.failed_payments_7d).toBe(1);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ metric: 'mrr_usd', message: 'subs boom' }),
        ])
      );
    });

    it('ignores malformed subscription payloads instead of throwing', async () => {
      const subscriptionsRepository = new InMemorySubscriptionsSourceRepository(
        [
          sub('sub_ok', [monthly(1000)], { created: daysAgoEpoch(60) }),
          null,
          'not json',
          { id: 'missing_fields' },
        ]
      );
      const { service } = buildService({}, { subscriptionsRepository });

      const result = await service.getMetrics();

      expect(result.mrr_usd).toBeCloseTo(10, 5);
      expect(result.active_paying_subs).toBe(1);
      expect(result.errors).toBeUndefined();
    });

    it('parses subscription payloads stored as JSON strings', async () => {
      const subscriptionsRepository = new InMemorySubscriptionsSourceRepository(
        [
          JSON.stringify(
            sub('sub_str', [monthly(2500)], { created: daysAgoEpoch(60) })
          ),
        ]
      );
      const { service } = buildService({}, { subscriptionsRepository });

      const result = await service.getMetrics();

      expect(result.mrr_usd).toBeCloseTo(25, 5);
      expect(result.active_paying_subs).toBe(1);
    });
  });

  describe('cancellation feedback', () => {
    it('returns top reasons (last 90 days) and recent comments from the repo', async () => {
      const cancellationRepo = new InMemoryCancellationFeedbackRepository();
      const inWindow = new Date(NOW_MS - 5 * SECONDS_PER_DAY * 1000);
      const tooOld = new Date(NOW_MS - 100 * SECONDS_PER_DAY * 1000);

      cancellationRepo.insert({
        reason: 'Too expensive',
        created_at: inWindow,
      });
      cancellationRepo.insert({
        reason: 'Too expensive',
        created_at: inWindow,
      });
      cancellationRepo.insert({
        reason: "I don't use it enough",
        created_at: inWindow,
      });
      cancellationRepo.insert({
        reason: 'Other',
        comment: 'missed Anki shared decks',
        created_at: inWindow,
      });
      cancellationRepo.insert({
        reason: 'Too expensive',
        created_at: tooOld,
      });

      const { service } = buildService(
        {},
        { cancellationRepository: cancellationRepo }
      );

      const result = await service.getMetrics();

      expect(result.cancellation_reasons_top).toEqual([
        { reason: 'Too expensive', count: 2 },
        { reason: "I don't use it enough", count: 1 },
        { reason: 'Other', count: 1 },
      ]);
      expect(result.cancellation_comments_recent).toEqual([
        {
          reason: 'Other',
          comment: 'missed Anki shared decks',
          created_at: inWindow.toISOString(),
        },
      ]);
    });

    it('caches cancellation metrics within the TTL', async () => {
      const cancellationRepo = new InMemoryCancellationFeedbackRepository();
      cancellationRepo.insert({
        reason: 'Too expensive',
        created_at: new Date(NOW_MS - 1000),
      });
      const countSpy = vi.spyOn(cancellationRepo, 'countByReason');
      const commentsSpy = vi.spyOn(cancellationRepo, 'recentComments');

      const { service } = buildService(
        {},
        { cancellationRepository: cancellationRepo }
      );

      await service.getMetrics();
      vi.advanceTimersByTime(10 * 60 * 1000);
      await service.getMetrics();

      expect(countSpy).toHaveBeenCalledTimes(1);
      expect(commentsSpy).toHaveBeenCalledTimes(1);
    });

    it('reports a per-metric error and returns null when the repo throws', async () => {
      const cancellationRepo: InMemoryCancellationFeedbackRepository =
        new InMemoryCancellationFeedbackRepository();
      vi.spyOn(cancellationRepo, 'countByReason').mockRejectedValueOnce(
        new Error('db down')
      );

      const { service } = buildService(
        {},
        { cancellationRepository: cancellationRepo }
      );

      const result = await service.getMetrics();

      expect(result.cancellation_reasons_top).toBeNull();
      expect(result.cancellation_comments_recent).toEqual([]);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            metric: 'cancellation_reasons_top',
            message: 'db down',
          }),
        ])
      );
    });
  });

  describe('removed re-engagement survey', () => {
    it('leaves the survey metrics out, cached rows included', async () => {
      const cacheRepository = new InMemoryBusinessMetricsCacheRepository();
      await cacheRepository.upsertMany([
        {
          key: 'reengagement_reasons_top' as BusinessMetricKey,
          value: [{ stopped_reason: 'Other', count: 1 }],
          cachedAt: new Date(NOW_MS),
          expiresAt: new Date(NOW_MS + 60_000),
        },
      ]);
      const { service } = buildService({}, { cacheRepository });

      const result = await service.getMetrics();

      expect(result).not.toHaveProperty('reengagement_reasons_top');
      expect(result).not.toHaveProperty('reengagement_comments_recent');
    });
  });

  describe('signup counts', () => {
    it('returns total users plus 24h and 7d signup windows from the repo', async () => {
      const signupCountsRepo = new InMemoryUserSignupCountsRepository();
      signupCountsRepo.setTotalUsers(19389);
      signupCountsRepo.addSignup(
        new Date(NOW_MS - 1 * SECONDS_PER_DAY * 1000 + 1000)
      );
      signupCountsRepo.addSignup(new Date(NOW_MS - 3 * SECONDS_PER_DAY * 1000));
      signupCountsRepo.addSignup(new Date(NOW_MS - 6 * SECONDS_PER_DAY * 1000));
      signupCountsRepo.addSignup(
        new Date(NOW_MS - 10 * SECONDS_PER_DAY * 1000)
      );

      const { service } = buildService(
        {},
        { signupCountsRepository: signupCountsRepo }
      );

      const result = await service.getMetrics();

      expect(result.total_users).toBe(19389);
      expect(result.signups_24h).toBe(1);
      expect(result.signups_7d).toBe(3);
    });

    it('caches signup counts within the TTL', async () => {
      const signupCountsRepo = new InMemoryUserSignupCountsRepository();
      signupCountsRepo.setTotalUsers(5);
      const totalSpy = vi.spyOn(signupCountsRepo, 'countTotalUsers');
      const sinceSpy = vi.spyOn(signupCountsRepo, 'countSignupsSince');

      const { service } = buildService(
        {},
        { signupCountsRepository: signupCountsRepo }
      );

      await service.getMetrics();
      vi.advanceTimersByTime(10 * 60 * 1000);
      await service.getMetrics();

      expect(totalSpy).toHaveBeenCalledTimes(1);
      expect(sinceSpy).toHaveBeenCalledTimes(2);
    });

    it('reports a per-metric error and nulls the windows when total count throws', async () => {
      const signupCountsRepo: IUserSignupCountsRepository =
        new InMemoryUserSignupCountsRepository();
      vi.spyOn(signupCountsRepo, 'countTotalUsers').mockRejectedValueOnce(
        new Error('counts down')
      );

      const { service } = buildService(
        {},
        { signupCountsRepository: signupCountsRepo }
      );

      const result = await service.getMetrics();

      expect(result.total_users).toBeNull();
      expect(result.mrr_usd).toBeCloseTo(0, 5);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            metric: 'total_users',
            message: 'counts down',
          }),
        ])
      );
    });

    it('omits the signup metrics when no counts repo is wired', async () => {
      const { service } = buildService({});

      const result = await service.getMetrics();

      expect(result.total_users).toBeNull();
      expect(result.signups_24h).toBeNull();
      expect(result.signups_7d).toBeNull();
    });
  });
});
