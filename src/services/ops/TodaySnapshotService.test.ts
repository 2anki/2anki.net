import { vi } from 'vitest';
import { InMemoryBusinessMetricsCacheRepository } from '../../data_layer/BusinessMetricsCacheRepository';
import { BusinessMetricsResponse } from './BusinessMetricsService';
import { ConversionMetricsResponse } from './ConversionMetricsService';
import { PaidValueMonitorResponse } from './PaidValueMonitorService';
import { PassUnlockMonitorResponse } from './PassUnlockMonitorService';
import {
  TODAY_SNAPSHOT_CACHE_KEY,
  TodaySnapshotService,
  TodaySnapshotSources,
  buildScoreRows,
  evaluateStatus,
} from './TodaySnapshotService';

const business = (
  overrides: Partial<BusinessMetricsResponse> = {}
): BusinessMetricsResponse =>
  ({
    mrr_usd: 6000,
    net_new_mrr_mtd_usd: 100,
    active_paying_subs: 729,
    churn_30d_pct: 9.1,
    failed_payments_7d: 4,
    new_paid_conversions_7d: 15,
    new_paid_conversions_prior_28d: 84,
    pass_sales_7d: { day_passes: 10, week_passes: 8, semester_passes: 5 },
    pass_sales_prior_28d: {
      day_passes: 40,
      week_passes: 32,
      semester_passes: 16,
    },
    churn_30d_breakdown: {
      churned: 9,
      ended: 6,
      scheduled: 3,
      voluntary: 8,
      payment_failed: 1,
      trailing_90d_avg_pct: 7.5,
      same_period_last_year_pct: null,
      by_tier: [],
    },
    mrr_timeseries: null,
    active_subs_timeseries: null,
    conversions_vs_churn_weekly: null,
    failed_payments_weekly: [
      { week: '2026-08-17', count: 2 },
      { week: '2026-08-24', count: 2 },
      { week: '2026-08-31', count: 9 },
    ],
    cancellation_reasons_top: null,
    cancellation_comments_recent: null,
    emoji_feedback_ratings: null,
    emoji_feedback_comments: null,
    happy_score: null,
    signup_countries_90d: null,
    total_users: 14460,
    signups_24h: 30,
    signups_7d: 216,
    as_of: '2026-09-09T00:00:00.000Z',
    cache_age_seconds: 0,
    ...overrides,
  }) as BusinessMetricsResponse;

const conversion = (
  overrides: Partial<ConversionMetricsResponse> = {}
): ConversionMetricsResponse =>
  ({
    free_conversions_7d: 300,
    paid_conversions_7d: 90,
    free_conversion_success_rate_7d: 96,
    paid_conversion_success_rate_7d: 88,
    free_blocked_by_plan_7d: 0,
    paid_blocked_by_plan_7d: 0,
    conversion_errors_7d_top_reasons: [],
    failed_conversions_weekly: [],
    new_accounts_downloaded_24h_rate_30d: 50,
    new_accounts_downloaded_after_signup_24h_rate_30d: 12,
    upload_to_download_rate_7d: 61.5,
    deck_quality_cohorts_30d: null,
    ...overrides,
  }) as ConversionMetricsResponse;

const passUnlock = (missing: number): PassUnlockMonitorResponse => ({
  window_since: '2026-09-02T00:00:00.000Z',
  as_of: '2026-09-09T00:00:00.000Z',
  grace_minutes: 30,
  checked: 20,
  granted: 20 - missing,
  missing,
  pending: 0,
  missingPayments: [],
});

const paidValue = (
  zeroTried: number,
  zeroNever: number
): PaidValueMonitorResponse => {
  const group = {
    checked: 10,
    withValue: 10 - zeroTried - zeroNever,
    zeroValueTried: zeroTried,
    zeroValueNeverTried: zeroNever,
    rows: [],
  };
  return {
    window_since: '2026-09-02T00:00:00.000Z',
    as_of: '2026-09-09T00:00:00.000Z',
    passes: group,
    claimedAnonymousPasses: {
      ...group,
      zeroValueTried: 0,
      zeroValueNeverTried: 0,
    },
    unclaimedAnonymousPasses: 0,
    newSubscriptions: { ...group, zeroValueTried: 0, zeroValueNeverTried: 0 },
  };
};

const sourcesFor = (
  overrides: Partial<TodaySnapshotSources> = {}
): TodaySnapshotSources => ({
  business: async () => business(),
  conversion: async () => conversion(),
  unresolvedErrorGroups: async () => 0,
  passUnlock: async () => passUnlock(0),
  paidValue: async () => paidValue(0, 0),
  ...overrides,
});

describe('evaluateStatus', () => {
  it.each([
    [null, { at_least: 10 }, 'none'],
    [5, null, 'none'],
    [70, { at_least: 70 }, 'green'],
    [60, { at_least: 70 }, 'amber'],
    [50, { at_least: 70 }, 'red'],
    [7, { at_most: 7 }, 'green'],
    [8, { at_most: 7 }, 'amber'],
    [9.1, { at_most: 7 }, 'red'],
    [0, { at_most: 0 }, 'green'],
    [1, { at_most: 0 }, 'red'],
    [1, { at_most: 0, missedSeverity: 'amber' as const }, 'amber'],
  ])('value %s against %j is %s', (value, target, expected) => {
    expect(evaluateStatus(value, target)).toBe(expected);
  });
});

describe('buildScoreRows', () => {
  const rows = buildScoreRows({
    business: business(),
    conversion: conversion(),
    unresolvedErrorGroups: 3,
    passUnlock: passUnlock(1),
    paidValue: paidValue(2, 1),
  });
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));

  it('sorts red before amber before green before untargeted', () => {
    const order = rows.map((row) => row.status);
    const rank = { red: 0, amber: 1, green: 2, none: 3 };
    for (let i = 1; i < order.length; i += 1) {
      expect(rank[order[i]]).toBeGreaterThanOrEqual(rank[order[i - 1]]);
    }
  });

  it('scores new paid against its own average week of the 28 days before', () => {
    expect(byId.new_paid_7d).toMatchObject({
      value: 15,
      target: 21,
      target_direction: 'at_least',
      status: 'red',
      delta: -6,
      delta_good: false,
      link: '/ops/business#revenue',
    });
  });

  it('sums the three pass kinds and scores them against their own average week', () => {
    expect(byId.pass_sales_7d).toMatchObject({
      value: 23,
      target: 22,
      target_direction: 'at_least',
      status: 'green',
      delta: 1,
    });
  });

  it('scores 30-day churn against its own trailing 90-day average', () => {
    expect(byId.churn_30d_pct).toMatchObject({
      value: 9.1,
      target: 7.5,
      target_direction: 'at_most',
      status: 'amber',
    });
  });

  it.each([
    ['missing', undefined, null],
    ['zero', 0, null],
  ])(
    'leaves new paid, pass sales and churn unscored when the baseline is %s',
    (_label, baseline, breakdown) => {
      const rows = buildScoreRows({
        business: business({
          new_paid_conversions_prior_28d: baseline,
          pass_sales_prior_28d:
            baseline == null
              ? baseline
              : { day_passes: 0, week_passes: 0, semester_passes: 0 },
          churn_30d_breakdown: breakdown,
        }),
        conversion: null,
        unresolvedErrorGroups: null,
        passUnlock: null,
        paidValue: null,
      });
      const unscored = Object.fromEntries(rows.map((row) => [row.id, row]));
      for (const id of ['new_paid_7d', 'pass_sales_7d', 'churn_30d_pct']) {
        expect(unscored[id]).toMatchObject({ target: null, status: 'none' });
      }
    }
  );

  it('uses the lower of free and paid success rates', () => {
    expect(byId.conversion_success_7d_pct).toMatchObject({
      value: 88,
      status: 'amber',
      format: 'percent',
    });
  });

  it('flags a failed-payment spike against twice the prior-week average', () => {
    expect(byId.failed_payments_week).toMatchObject({
      value: 9,
      target: 4,
      target_direction: 'at_most',
      status: 'red',
      delta: 7,
      delta_good: false,
    });
  });

  it('leaves upload to download untargeted with a neutral status', () => {
    expect(byId.upload_to_download_7d).toMatchObject({
      value: 61.5,
      target: null,
      status: 'none',
    });
  });

  it('turns the two monitors into red and amber rows', () => {
    expect(byId.missing_pass_unlocks_7d).toMatchObject({
      value: 1,
      status: 'red',
      link: '/ops/business#pass-unlocks',
    });
    expect(byId.zero_value_paid_7d).toMatchObject({
      value: 3,
      status: 'amber',
    });
    expect(byId.unresolved_error_groups).toMatchObject({
      value: 3,
      status: 'red',
      link: '/ops/errors',
    });
  });

  it('reads the 90-day happy score off the business metrics', () => {
    const rows = buildScoreRows({
      business: business({
        happy_score: [
          {
            window: '7d',
            love: 2,
            low: 1,
            n: 3,
            score_pct: null,
            asks: 20,
            response_rate_pct: 15,
          },
          {
            window: '90d',
            love: 40,
            low: 20,
            n: 60,
            score_pct: 66.7,
            asks: 500,
            response_rate_pct: 12,
          },
        ],
      }),
      conversion: null,
      unresolvedErrorGroups: null,
      passUnlock: null,
      paidValue: null,
    });
    const row = rows.find((r) => r.id === 'happy_score_90d_pct');
    expect(row).toMatchObject({
      value: 66.7,
      target: 60,
      status: 'green',
      lever: 'health',
      window_label: '90d',
      link: '/ops/business#happy-score',
    });
  });

  it('leaves the happy score row unscored while the sample is too small', () => {
    const rows = buildScoreRows({
      business: business({
        happy_score: [
          {
            window: '90d',
            love: 5,
            low: 2,
            n: 7,
            score_pct: null,
            asks: null,
            response_rate_pct: null,
          },
        ],
      }),
      conversion: null,
      unresolvedErrorGroups: null,
      passUnlock: null,
      paidValue: null,
    });
    const row = rows.find((r) => r.id === 'happy_score_90d_pct');
    expect(row).toMatchObject({ value: null, status: 'none' });
  });

  it('scores the same rows whatever the MRR figure is', () => {
    const withOtherMrr = buildScoreRows({
      business: business({ mrr_usd: 15 }),
      conversion: conversion(),
      unresolvedErrorGroups: 3,
      passUnlock: passUnlock(1),
      paidValue: paidValue(2, 1),
    });

    expect(withOtherMrr).toEqual(rows);
  });

  it('scores the same rows whether or not the sales figure came through', () => {
    const inputs = {
      conversion: conversion(),
      unresolvedErrorGroups: 3,
      passUnlock: passUnlock(1),
      paidValue: paidValue(2, 1),
    };
    const period = {
      start: '2026-09-01T00:00:00.000Z',
      end: '2026-09-09T00:00:00.000Z',
      by_currency: [],
    };
    const withSales = buildScoreRows({
      ...inputs,
      business: business({
        sales_monthly: {
          this_month: period,
          last_month_to_date: period,
          last_month: period,
        },
      }),
    });
    const withSalesError = buildScoreRows({
      ...inputs,
      business: business({
        sales_monthly: null,
        errors: [{ metric: 'sales_monthly', message: 'stripe down' }],
      }),
    });

    expect(withSales).toEqual(rows);
    expect(withSalesError).toEqual(rows);
  });

  it('renders every row with a null value when a source is missing', () => {
    const empty = buildScoreRows({
      business: null,
      conversion: null,
      unresolvedErrorGroups: null,
      passUnlock: null,
      paidValue: null,
    });
    expect(empty).toHaveLength(11);
    for (const row of empty) {
      expect(row.value).toBeNull();
      expect(row.status).toBe('none');
    }
  });

  it('does not flag failed payments when the prior weeks average zero', () => {
    const [row] = buildScoreRows({
      business: business({
        failed_payments_weekly: [
          { week: '2026-08-24', count: 0 },
          { week: '2026-08-31', count: 3 },
        ],
      }),
      conversion: null,
      unresolvedErrorGroups: null,
      passUnlock: null,
      paidValue: null,
    }).filter((r) => r.id === 'failed_payments_week');
    expect(row).toMatchObject({ value: 3, target: null, status: 'none' });
  });
});

describe('TodaySnapshotService', () => {
  const t0 = new Date('2026-09-09T10:00:00.000Z');

  it('computes, caches, and reports zero cache age on a cold start', async () => {
    const cache = new InMemoryBusinessMetricsCacheRepository();
    const service = new TodaySnapshotService(
      sourcesFor(),
      cache,
      5 * 60 * 1000,
      () => t0
    );
    const snapshot = await service.getSnapshot();
    expect(snapshot.rows).toHaveLength(11);
    expect(snapshot).toMatchObject({
      as_of: t0.toISOString(),
      cache_age_seconds: 0,
      stale: false,
      errors: [],
    });
    const entries = await cache.loadAll();
    expect(entries.map((e) => e.key)).toEqual([TODAY_SNAPSHOT_CACHE_KEY]);
  });

  it('serves the cached snapshot inside the TTL without recomputing', async () => {
    const cache = new InMemoryBusinessMetricsCacheRepository();
    const businessSource = vi.fn(async () => business());
    let now = t0;
    const service = new TodaySnapshotService(
      sourcesFor({ business: businessSource }),
      cache,
      5 * 60 * 1000,
      () => now
    );
    await service.getSnapshot();
    now = new Date(t0.getTime() + 90 * 1000);
    const second = await service.getSnapshot();
    expect(businessSource).toHaveBeenCalledTimes(1);
    expect(second.cache_age_seconds).toBe(90);
    expect(second.stale).toBe(false);
  });

  it('recomputes once the TTL has passed', async () => {
    const cache = new InMemoryBusinessMetricsCacheRepository();
    const businessSource = vi.fn(async () => business());
    let now = t0;
    const service = new TodaySnapshotService(
      sourcesFor({ business: businessSource }),
      cache,
      5 * 60 * 1000,
      () => now
    );
    await service.getSnapshot();
    now = new Date(t0.getTime() + 6 * 60 * 1000);
    await service.getSnapshot();
    expect(businessSource).toHaveBeenCalledTimes(2);
  });

  it('records a failed source as an error and nulls only its rows', async () => {
    const service = new TodaySnapshotService(
      sourcesFor({
        passUnlock: async () => {
          throw new Error('stripe timeout');
        },
      }),
      new InMemoryBusinessMetricsCacheRepository(),
      5 * 60 * 1000,
      () => t0
    );
    const snapshot = await service.getSnapshot();
    expect(snapshot.errors).toEqual([
      { source: 'pass_unlock', message: 'stripe timeout' },
    ]);
    const unlock = snapshot.rows.find(
      (r) => r.id === 'missing_pass_unlocks_7d'
    );
    expect(unlock?.value).toBeNull();
    expect(snapshot.rows.find((r) => r.id === 'new_paid_7d')?.value).toBe(15);
  });

  it('serves the stale snapshot when every source fails after expiry', async () => {
    const cache = new InMemoryBusinessMetricsCacheRepository();
    let failing = false;
    const boom = async (): Promise<never> => {
      throw new Error('db down');
    };
    let now = t0;
    const service = new TodaySnapshotService(
      {
        business: () => (failing ? boom() : Promise.resolve(business())),
        conversion: () => (failing ? boom() : Promise.resolve(conversion())),
        unresolvedErrorGroups: () => (failing ? boom() : Promise.resolve(0)),
        passUnlock: () => (failing ? boom() : Promise.resolve(passUnlock(0))),
        paidValue: () => (failing ? boom() : Promise.resolve(paidValue(0, 0))),
      },
      cache,
      5 * 60 * 1000,
      () => now
    );
    await service.getSnapshot();
    failing = true;
    now = new Date(t0.getTime() + 10 * 60 * 1000);
    const stale = await service.getSnapshot();
    expect(stale.stale).toBe(true);
    expect(stale.cache_age_seconds).toBe(600);
    expect(stale.rows).toHaveLength(11);
  });

  it('throws when every source fails and nothing is cached', async () => {
    const boom = async (): Promise<never> => {
      throw new Error('db down');
    };
    const service = new TodaySnapshotService(
      {
        business: boom,
        conversion: boom,
        unresolvedErrorGroups: boom,
        passUnlock: boom,
        paidValue: boom,
      },
      new InMemoryBusinessMetricsCacheRepository(),
      5 * 60 * 1000,
      () => t0
    );
    await expect(service.getSnapshot()).rejects.toThrow(
      'every today-snapshot source failed'
    );
  });
});
