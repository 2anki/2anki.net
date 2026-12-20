import { vi } from 'vitest';
import type { BusinessMetricsResponse } from './BusinessMetricsService';
import type { PaidValueMonitorResponse } from './PaidValueMonitorService';
import {
  WeeklyOpsFiguresService,
  WeeklyOpsSources,
} from './WeeklyOpsFiguresService';

const WEEK_START = new Date('2026-11-30T00:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

class KnexTimeoutError extends Error {
  name = 'KnexTimeoutError';
}

const salesPeriod = (start: string, end: string, usdCents: number) => ({
  start,
  end,
  by_currency: [
    {
      currency: 'usd',
      subscriptions_cents: usdCents,
      passes_cents: 0,
      credit_packs_cents: 0,
      other_cents: 0,
      total_cents: usdCents,
      charges: 3,
    },
  ],
});

const weeklyPoints = () => [
  { week: '2026-10-26', new_paying: 9, churned: 9, ended: 4, scheduled: 5 },
  { week: '2026-11-02', new_paying: 10, churned: 9, ended: 6, scheduled: 3 },
  { week: '2026-11-09', new_paying: 11, churned: 9, ended: 5, scheduled: 4 },
  { week: '2026-11-16', new_paying: 12, churned: 9, ended: 7, scheduled: 2 },
  { week: '2026-11-23', new_paying: 7, churned: 30, ended: 2, scheduled: 28 },
  { week: '2026-11-30', new_paying: 14, churned: 10, ended: 6, scheduled: 4 },
  { week: '2026-12-07', new_paying: 1, churned: 0, ended: 0, scheduled: 0 },
];

const business = (
  overrides: Partial<BusinessMetricsResponse> = {}
): BusinessMetricsResponse =>
  ({
    conversions_vs_churn_weekly: weeklyPoints(),
    sales_monthly: {
      this_month: salesPeriod(
        '2026-12-01T00:00:00.000Z',
        '2026-12-08T09:00:00.000Z',
        80_000
      ),
      last_month_to_date: salesPeriod(
        '2026-11-01T00:00:00.000Z',
        '2026-11-08T09:00:00.000Z',
        100_000
      ),
      last_month: salesPeriod(
        '2026-11-01T00:00:00.000Z',
        '2026-12-01T00:00:00.000Z',
        400_000
      ),
    },
    ...overrides,
  }) as BusinessMetricsResponse;

const valueGroup = (tried: number, never: number) => ({
  checked: tried + never,
  withValue: 0,
  zeroValueTried: tried,
  zeroValueNeverTried: never,
  rows: [],
});

const paidValueFor = (
  tried: number,
  never: number
): PaidValueMonitorResponse => ({
  window_since: WEEK_START.toISOString(),
  as_of: WEEK_START.toISOString(),
  passes: valueGroup(tried, never),
  claimedAnonymousPasses: valueGroup(1, 0),
  unclaimedAnonymousPasses: 0,
  newSubscriptions: valueGroup(0, 1),
});

const sources = (
  overrides: Partial<WeeklyOpsSources> = {}
): WeeklyOpsSources => ({
  businessMetrics: async () => business(),
  passSalesBetween: async (start: Date) =>
    start.getTime() === WEEK_START.getTime()
      ? { day_passes: 10, week_passes: 6, semester_passes: 2 }
      : { day_passes: 40, week_passes: 24, semester_passes: 8 },
  paidValue: async (since: Date) =>
    since.getTime() === WEEK_START.getTime()
      ? paidValueFor(3, 4)
      : paidValueFor(1, 2),
  ...overrides,
});

describe('WeeklyOpsFiguresService', () => {
  it('reads the week from the weekly series and averages the four weeks before it', async () => {
    const figures = await new WeeklyOpsFiguresService(sources()).collect(
      WEEK_START
    );

    expect(figures.week).toBe('2026-11-30');
    expect(figures.subscriptions).toEqual({
      available: true,
      value: {
        newPaying: { lastWeek: 14, average: 10 },
        ended: { lastWeek: 6, average: 5 },
        stillRunningCancels: 4,
      },
    });
  });

  it('counts only subscriptions that ended as churn, and cancels still running apart', async () => {
    const figures = await new WeeklyOpsFiguresService(sources()).collect(
      new Date('2026-11-23T00:00:00.000Z')
    );

    expect(figures.subscriptions).toMatchObject({
      available: true,
      value: {
        ended: { lastWeek: 2, average: 5.5 },
        stillRunningCancels: 28,
      },
    });
  });

  it('compares sales this month with last month by the same day', async () => {
    const figures = await new WeeklyOpsFiguresService(sources()).collect(
      WEEK_START
    );

    expect(figures.sales).toEqual({
      available: true,
      value: {
        daysIntoMonth: 7,
        currencies: [
          {
            currency: 'usd',
            thisMonthCents: 80_000,
            lastMonthToDateCents: 100_000,
          },
        ],
      },
    });
  });

  it('compares pass sales for the week with the 28 days before it', async () => {
    const passSalesBetween = vi.fn(sources().passSalesBetween);
    const figures = await new WeeklyOpsFiguresService(
      sources({ passSalesBetween })
    ).collect(WEEK_START);

    expect(figures.passSales).toEqual({
      available: true,
      value: { lastWeek: 18, average: 18 },
    });
    expect(passSalesBetween.mock.calls).toEqual(
      expect.arrayContaining([
        [WEEK_START, new Date(WEEK_START.getTime() + 7 * DAY_MS)],
        [new Date(WEEK_START.getTime() - 28 * DAY_MS), WEEK_START],
      ])
    );
  });

  it('sums paid users with no deck across passes and subscriptions for each week', async () => {
    const paidValue = vi.fn(sources().paidValue);
    const figures = await new WeeklyOpsFiguresService(
      sources({ paidValue })
    ).collect(WEEK_START);

    expect(figures.paidNoDeck).toEqual({
      available: true,
      value: {
        triedAndFailed: { lastWeek: 4, average: 2 },
        neverTried: { lastWeek: 5, average: 3 },
      },
    });
    expect(paidValue).toHaveBeenCalledTimes(5);
    expect(paidValue).toHaveBeenCalledWith(
      new Date(WEEK_START.getTime() - 28 * DAY_MS),
      new Date(WEEK_START.getTime() - 21 * DAY_MS)
    );
  });

  it('marks each source it could not read as unavailable, naming the error class and code but not its message', async () => {
    const figures = await new WeeklyOpsFiguresService(
      sources({
        businessMetrics: async () =>
          business({
            conversions_vs_churn_weekly: null,
            sales_monthly: null,
            errors: [
              {
                metric: 'conversions_vs_churn_weekly',
                message: 'Stripe timed out',
              },
              { metric: 'sales_monthly', message: 'rate limited' },
            ],
          }),
        passSalesBetween: async () => {
          throw Object.assign(
            new Error("select * from events where email = 'a@example.com'"),
            { code: 'ECONNREFUSED' }
          );
        },
        paidValue: async () => {
          throw new KnexTimeoutError('Knex: Timeout acquiring a connection');
        },
      })
    ).collect(WEEK_START);

    expect(figures).toEqual({
      week: '2026-11-30',
      subscriptions: {
        available: false,
        source: 'Stripe subscriptions',
        reason: 'Stripe timed out',
      },
      sales: {
        available: false,
        source: 'Stripe sales',
        reason: 'rate limited',
      },
      passSales: {
        available: false,
        source: 'pass sales',
        reason: 'Error ECONNREFUSED',
      },
      paidNoDeck: {
        available: false,
        source: 'paid value monitor',
        reason: 'KnexTimeoutError',
      },
    });
  });

  it('marks subscriptions and sales unavailable when business metrics fail outright', async () => {
    const figures = await new WeeklyOpsFiguresService(
      sources({
        businessMetrics: async () => {
          throw new TypeError('cache read failed');
        },
      })
    ).collect(WEEK_START);

    expect(figures.subscriptions).toEqual({
      available: false,
      source: 'business metrics',
      reason: 'TypeError',
    });
    expect(figures.sales).toEqual({
      available: false,
      source: 'business metrics',
      reason: 'TypeError',
    });
  });

  it('marks subscriptions unavailable when the series lacks four earlier weeks', async () => {
    const figures = await new WeeklyOpsFiguresService(sources()).collect(
      new Date('2026-11-16T00:00:00.000Z')
    );

    expect(figures.subscriptions).toEqual({
      available: false,
      source: 'Stripe subscriptions',
      reason: 'fewer than 4 earlier weeks in the series',
    });
  });
});
