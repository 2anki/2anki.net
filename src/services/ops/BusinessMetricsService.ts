import type { Stripe } from 'stripe';
import type StripeTypes from 'stripe';

import { getStripe } from '../../lib/integrations/stripe';
import { isPaused } from '../../lib/subscriptions/isPaused';
import {
  BusinessCacheKey,
  BusinessMetricsCacheEntry,
  IBusinessMetricsCacheRepository,
  InMemoryBusinessMetricsCacheRepository,
} from '../../data_layer/BusinessMetricsCacheRepository';
import {
  CancellationCommentEntry,
  CancellationReasonCount,
  ICancellationFeedbackRepository,
  InMemoryCancellationFeedbackRepository,
} from '../../data_layer/CancellationFeedbackRepository';
import {
  EmojiFeedbackCommentEntry,
  EmojiFeedbackRatingCount,
  IEmojiFeedbackRepository,
  InMemoryEmojiFeedbackRepository,
} from '../../data_layer/EmojiFeedbackRepository';
import {
  computeHappyScore,
  HAPPY_SCORE_ASK_EVENT,
  HAPPY_SCORE_WINDOWS,
  HappyScoreWindow,
} from '../../lib/happyScore';
import {
  ISignupCountryRepository,
  IUserSignupCountsRepository,
  SignupCountryCount,
} from '../../data_layer/UsersRepository';
import {
  ISubscriptionsSourceRepository,
  InMemorySubscriptionsSourceRepository,
} from '../../data_layer/SubscriptionsSourceRepository';
import type {
  IPassSalesRepository,
  PassSalesCounts,
} from '../../data_layer/EventsMetricsRepository';
import type {
  ActiveSubsTimeseriesPoint,
  BusinessMetricError,
  BusinessMetricKey,
  BusinessMetricsResponse,
  ChurnBreakdown,
  ChurnTierPoint,
  ConversionsChurnWeekPoint,
  FailedPaymentsWeekPoint,
  MonthlySales,
  MrrTimeseriesPoint,
} from '../../types/ops/BusinessMetrics';
import {
  computeMonthlySales,
  OneTimeSale,
  oneTimeSaleFromCheckoutSession,
  SaleCharge,
  salesWindowStartMs,
} from './monthlySales';

export type {
  ActiveSubsTimeseriesPoint,
  BusinessMetricError,
  BusinessMetricKey,
  BusinessMetricsResponse,
  ChurnBreakdown,
  ChurnTierPoint,
  ConversionsChurnWeekPoint,
  FailedPaymentsWeekPoint,
  MrrTimeseriesPoint,
};

export const BUSINESS_METRICS_CACHE_TTL_MS = 15 * 60 * 1000;
export const CANCELLATION_REASONS_LOOKBACK_DAYS = 90;
export const CANCELLATION_COMMENTS_LIMIT = 20;
export const EMOJI_FEEDBACK_LOOKBACK_DAYS = 30;
export const EMOJI_FEEDBACK_COMMENTS_LIMIT = 20;
export const SIGNUP_COUNTRIES_LOOKBACK_DAYS = 90;
export const SIGNUP_COUNTRIES_LIMIT = 10;
export const SIGNUPS_24H_LOOKBACK_DAYS = 1;
export const SIGNUPS_7D_LOOKBACK_DAYS = 7;

export interface IHappyScoreAskRepository {
  countDistinctAsks(name: string, since: Date): Promise<number>;
  firstEventAt(name: string): Promise<Date | null>;
}

const DECK_DONE_FEEDBACK_PAGE = 'downloads/deck_done';

export interface BusinessMetricsServiceDeps {
  stripeFactory?: () => Stripe;
  cacheTtlMs?: number;
  cacheRepository?: IBusinessMetricsCacheRepository;
  cancellationRepository?: ICancellationFeedbackRepository;
  emojiFeedbackRepository?: IEmojiFeedbackRepository;
  happyScoreAskRepository?: IHappyScoreAskRepository;
  signupCountryRepository?: ISignupCountryRepository;
  signupCountsRepository?: IUserSignupCountsRepository;
  passSalesRepository?: IPassSalesRepository;
  subscriptionsRepository?: ISubscriptionsSourceRepository;
}

const SECONDS_PER_DAY = 24 * 60 * 60;
const STRIPE_PAGE_LIMIT = 100;
const MRR_HISTORY_DAYS = 90;
const WEEKLY_HISTORY_WEEKS = 12;
const FAILED_INVOICES_LOOKBACK_DAYS = WEEKLY_HISTORY_WEEKS * 7;
// A pass charge lands minutes after its Checkout session is created, so a
// day of slack before the sales window catches every session it needs.
const SALES_SESSION_SLACK_MS = SECONDS_PER_DAY * 1000;

const INTERVAL_TO_MONTHLY_FACTOR: Record<string, number> = {
  month: 1,
  year: 1 / 12,
  week: 4.33,
  day: 30,
};

interface NormalizedSubscription {
  id: string;
  status: string;
  createdMs: number;
  inactiveFromMs: number | null;
  // ended_at alone: null while a cancel is only scheduled for period end.
  endedMs: number | null;
  canceledMs: number | null;
  cancelReason: string | null;
  tier: string;
  monthlyCents: number;
  paused: boolean;
}

interface NormalizedInvoice {
  id: string;
  status: string;
  attemptCount: number;
  createdMs: number;
}

const STRIPE_SUBS_CACHE_KEY: BusinessCacheKey = '_stripe_subs';
const STRIPE_INVOICES_CACHE_KEY: BusinessCacheKey = '_stripe_invoices';

const SUBS_DERIVED_METRICS: BusinessMetricKey[] = [
  'mrr_usd',
  'active_paying_subs',
  'net_new_mrr_mtd_usd',
  'new_paid_conversions_7d',
  'new_paid_conversions_prior_28d',
  'churn_30d_pct',
  'churn_30d_breakdown',
  'mrr_timeseries',
  'active_subs_timeseries',
  'conversions_vs_churn_weekly',
];

const INVOICES_DERIVED_METRICS: BusinessMetricKey[] = [
  'failed_payments_7d',
  'failed_payments_weekly',
];

interface SourceRefreshResult {
  subs: NormalizedSubscription[] | null;
  invoices: NormalizedInvoice[] | null;
  subsError: string | null;
  invoicesError: string | null;
}

interface ResolvedSources {
  subs: NormalizedSubscription[] | null;
  invoices: NormalizedInvoice[] | null;
  subsError: string | null;
  invoicesError: string | null;
  subsEntry: BusinessMetricsCacheEntry | null;
  invoicesEntry: BusinessMetricsCacheEntry | null;
}

export class BusinessMetricsService {
  private readonly stripeFactory: () => Stripe;

  private readonly cacheTtlMs: number;

  private readonly cacheRepository: IBusinessMetricsCacheRepository;

  private readonly cancellationRepository: ICancellationFeedbackRepository;

  private readonly emojiFeedbackRepository: IEmojiFeedbackRepository;

  private readonly happyScoreAskRepository: IHappyScoreAskRepository | null;

  private readonly signupCountryRepository: ISignupCountryRepository | null;

  private readonly signupCountsRepository: IUserSignupCountsRepository | null;

  private readonly passSalesRepository: IPassSalesRepository | null;

  private readonly subscriptionsRepository: ISubscriptionsSourceRepository;

  private inflightSourceRefresh: Promise<SourceRefreshResult> | null = null;

  private inflightSalesRefresh: Promise<BusinessMetricsCacheEntry> | null =
    null;

  constructor(deps: BusinessMetricsServiceDeps = {}) {
    this.stripeFactory = deps.stripeFactory ?? (() => getStripe());
    this.cacheTtlMs = deps.cacheTtlMs ?? BUSINESS_METRICS_CACHE_TTL_MS;
    this.cacheRepository =
      deps.cacheRepository ?? new InMemoryBusinessMetricsCacheRepository();
    this.cancellationRepository =
      deps.cancellationRepository ??
      new InMemoryCancellationFeedbackRepository();
    this.emojiFeedbackRepository =
      deps.emojiFeedbackRepository ?? new InMemoryEmojiFeedbackRepository();
    this.happyScoreAskRepository = deps.happyScoreAskRepository ?? null;
    this.signupCountryRepository = deps.signupCountryRepository ?? null;
    this.signupCountsRepository = deps.signupCountsRepository ?? null;
    this.passSalesRepository = deps.passSalesRepository ?? null;
    this.subscriptionsRepository =
      deps.subscriptionsRepository ??
      new InMemorySubscriptionsSourceRepository();
  }

  async getMetrics(): Promise<BusinessMetricsResponse> {
    const now = new Date();
    const errors: BusinessMetricError[] = [];

    const cachedByKey = await this.loadCacheMap();

    const sources = await this.resolveSources(cachedByKey, now);

    const dbTasks = this.buildDbMetricTasks(now);
    const usedEntries: BusinessMetricsCacheEntry[] = [];
    const freshEntries: BusinessMetricsCacheEntry[] = [];

    if (sources.subsEntry != null) usedEntries.push(sources.subsEntry);
    if (sources.invoicesEntry != null) usedEntries.push(sources.invoicesEntry);

    const salesPending = this.resolveSales(
      cachedByKey,
      now,
      usedEntries,
      errors
    );

    const dbSettled = await Promise.all(
      dbTasks.map(({ key, fetch }) =>
        this.resolveMetric(
          key,
          fetch,
          now,
          cachedByKey,
          usedEntries,
          freshEntries
        ).catch((error: unknown) => {
          const message =
            error instanceof Error ? error.message : String(error);
          errors.push({ metric: key, message });
          return null;
        })
      )
    );

    const salesMonthly = await salesPending;

    if (freshEntries.length > 0) {
      try {
        await this.cacheRepository.upsertMany(freshEntries);
      } catch (error) {
        console.error('[ops] business metrics cache upsert failed', error);
      }
    }

    const dbValueByKey = new Map<BusinessMetricKey, unknown>();
    dbTasks.forEach(({ key }, idx) => {
      dbValueByKey.set(key, dbSettled[idx]);
    });

    const cacheAgeSeconds = computeCacheAgeSeconds(usedEntries, now);

    const subs = sources.subs;
    const invoices = sources.invoices;
    const fromSubs = <T>(fn: (s: NormalizedSubscription[]) => T): T | null =>
      subs != null ? fn(subs) : null;
    const fromInvoices = <T>(fn: (i: NormalizedInvoice[]) => T): T | null =>
      invoices != null ? fn(invoices) : null;

    const response: BusinessMetricsResponse = {
      mrr_usd: fromSubs((s) => computeMrrUsd(s, now)),
      sales_monthly: salesMonthly,
      net_new_mrr_mtd_usd: fromSubs((s) => computeNetNewMrrMtdUsd(s, now)),
      active_paying_subs: fromSubs((s) => computeActiveCount(s, now)),
      churn_30d_pct: fromSubs((s) => computeChurn30dPct(s, now)),
      churn_30d_breakdown: fromSubs((s) => computeChurnBreakdown(s, now)),
      failed_payments_7d: fromInvoices((i) => computeFailedPayments7d(i, now)),
      new_paid_conversions_7d: fromSubs((s) =>
        computeNewPaidConversions7d(s, now)
      ),
      new_paid_conversions_prior_28d: fromSubs((s) =>
        computeNewPaidConversionsPrior28d(s, now)
      ),
      pass_sales_7d: dbValueByKey.has('pass_sales_7d')
        ? (dbValueByKey.get('pass_sales_7d') as PassSalesCounts | null)
        : null,
      pass_sales_prior_28d: dbValueByKey.has('pass_sales_prior_28d')
        ? (dbValueByKey.get('pass_sales_prior_28d') as PassSalesCounts | null)
        : null,
      mrr_timeseries: fromSubs((s) => computeMrrTimeseries(s, now)),
      active_subs_timeseries: fromSubs((s) =>
        computeActiveSubsTimeseries(s, now)
      ),
      conversions_vs_churn_weekly: fromSubs((s) =>
        computeConversionsChurnWeekly(s, now)
      ),
      failed_payments_weekly: fromInvoices((i) =>
        computeFailedPaymentsWeekly(i, now)
      ),
      cancellation_reasons_top: dbValueByKey.get('cancellation_reasons_top') as
        | CancellationReasonCount[]
        | null,
      cancellation_comments_recent: dbValueByKey.get(
        'cancellation_comments_recent'
      ) as CancellationCommentEntry[] | null,
      emoji_feedback_ratings: dbValueByKey.get('emoji_feedback_ratings') as
        | EmojiFeedbackRatingCount[]
        | null,
      emoji_feedback_comments: dbValueByKey.get('emoji_feedback_comments') as
        | EmojiFeedbackCommentEntry[]
        | null,
      happy_score: dbValueByKey.get('happy_score') as HappyScoreWindow[] | null,
      signup_countries_90d: dbValueByKey.has('signup_countries_90d')
        ? (dbValueByKey.get('signup_countries_90d') as
            | SignupCountryCount[]
            | null)
        : null,
      total_users: dbValueByKey.has('total_users')
        ? (dbValueByKey.get('total_users') as number | null)
        : null,
      signups_24h: dbValueByKey.has('signups_24h')
        ? (dbValueByKey.get('signups_24h') as number | null)
        : null,
      signups_7d: dbValueByKey.has('signups_7d')
        ? (dbValueByKey.get('signups_7d') as number | null)
        : null,
      as_of: now.toISOString(),
      cache_age_seconds: cacheAgeSeconds,
    };

    if (sources.subsError != null) {
      for (const key of SUBS_DERIVED_METRICS) {
        errors.push({ metric: key, message: sources.subsError });
      }
    }
    if (sources.invoicesError != null) {
      for (const key of INVOICES_DERIVED_METRICS) {
        errors.push({ metric: key, message: sources.invoicesError });
      }
    }

    if (errors.length > 0) {
      response.errors = errors;
    }

    return response;
  }

  // Test helper: lets a test await a background SWR refresh.
  // Production callers never need this; SWR is fire-and-forget by design.
  async waitForInflightRefresh(): Promise<void> {
    const inflight = this.inflightSourceRefresh;
    if (inflight != null) {
      try {
        await inflight;
      } catch {
        // background refresh errors are surfaced on the next request's error array
      }
    }
  }

  private async fetchHappyScoreWindows(now: Date): Promise<HappyScoreWindow[]> {
    return Promise.all(
      HAPPY_SCORE_WINDOWS.map(async ({ label, days }) => {
        const windowStart = new Date(
          now.getTime() - days * SECONDS_PER_DAY * 1000
        );
        const firstAsk =
          this.happyScoreAskRepository == null
            ? null
            : await this.happyScoreAskRepository.firstEventAt(
                HAPPY_SCORE_ASK_EVENT
              );
        const since =
          firstAsk != null && firstAsk > windowStart ? firstAsk : windowStart;
        const [counts, asks] = await Promise.all([
          this.emojiFeedbackRepository.countByRating(
            since,
            DECK_DONE_FEEDBACK_PAGE
          ),
          this.happyScoreAskRepository == null
            ? Promise.resolve(null)
            : this.happyScoreAskRepository.countDistinctAsks(
                HAPPY_SCORE_ASK_EVENT,
                since
              ),
        ]);
        return computeHappyScore(label, counts, asks);
      })
    );
  }

  private buildDbMetricTasks(
    now: Date
  ): Array<{ key: BusinessMetricKey; fetch: () => Promise<unknown> }> {
    const tasks: Array<{
      key: BusinessMetricKey;
      fetch: () => Promise<unknown>;
    }> = [
      {
        key: 'cancellation_reasons_top',
        fetch: () =>
          this.cancellationRepository.countByReason(
            new Date(
              now.getTime() -
                CANCELLATION_REASONS_LOOKBACK_DAYS * SECONDS_PER_DAY * 1000
            )
          ),
      },
      {
        key: 'cancellation_comments_recent',
        fetch: () =>
          this.cancellationRepository.recentComments(
            CANCELLATION_COMMENTS_LIMIT
          ),
      },
      {
        key: 'emoji_feedback_ratings',
        fetch: () =>
          this.emojiFeedbackRepository.countByRating(
            new Date(
              now.getTime() -
                EMOJI_FEEDBACK_LOOKBACK_DAYS * SECONDS_PER_DAY * 1000
            )
          ),
      },
      {
        key: 'emoji_feedback_comments',
        fetch: () =>
          this.emojiFeedbackRepository.recentComments(
            EMOJI_FEEDBACK_COMMENTS_LIMIT
          ),
      },
      {
        key: 'happy_score',
        fetch: () => this.fetchHappyScoreWindows(now),
      },
    ];

    if (this.passSalesRepository != null) {
      const passSales = this.passSalesRepository;
      const windowStart = new Date(now.getTime() - 7 * SECONDS_PER_DAY * 1000);
      tasks.push(
        {
          key: 'pass_sales_7d',
          fetch: () => passSales.passSalesSince(windowStart),
        },
        {
          key: 'pass_sales_prior_28d',
          fetch: () =>
            passSales.passSalesBetween(
              new Date(windowStart.getTime() - 28 * SECONDS_PER_DAY * 1000),
              windowStart
            ),
        }
      );
    }

    if (this.signupCountryRepository != null) {
      tasks.push({
        key: 'signup_countries_90d',
        fetch: () =>
          this.signupCountryRepository!.countBySignupCountry(
            new Date(
              now.getTime() -
                SIGNUP_COUNTRIES_LOOKBACK_DAYS * SECONDS_PER_DAY * 1000
            ),
            SIGNUP_COUNTRIES_LIMIT
          ),
      });
    }

    if (this.signupCountsRepository != null) {
      const repo = this.signupCountsRepository;
      tasks.push(
        {
          key: 'total_users',
          fetch: () => repo.countTotalUsers(),
        },
        {
          key: 'signups_24h',
          fetch: () =>
            repo.countSignupsSince(
              new Date(
                now.getTime() -
                  SIGNUPS_24H_LOOKBACK_DAYS * SECONDS_PER_DAY * 1000
              )
            ),
        },
        {
          key: 'signups_7d',
          fetch: () =>
            repo.countSignupsSince(
              new Date(
                now.getTime() -
                  SIGNUPS_7D_LOOKBACK_DAYS * SECONDS_PER_DAY * 1000
              )
            ),
        }
      );
    }

    return tasks;
  }

  private async resolveSources(
    cachedByKey: Map<BusinessCacheKey, BusinessMetricsCacheEntry>,
    now: Date
  ): Promise<ResolvedSources> {
    const cachedSubs = cachedByKey.get(STRIPE_SUBS_CACHE_KEY);
    const cachedInvoices = cachedByKey.get(STRIPE_INVOICES_CACHE_KEY);
    const subsFresh =
      cachedSubs != null && cachedSubs.expiresAt.getTime() > now.getTime();
    const invoicesFresh =
      cachedInvoices != null &&
      cachedInvoices.expiresAt.getTime() > now.getTime();

    if (subsFresh && invoicesFresh) {
      return {
        subs: cachedSubs!.value as NormalizedSubscription[],
        invoices: cachedInvoices!.value as NormalizedInvoice[],
        subsError: null,
        invoicesError: null,
        subsEntry: cachedSubs!,
        invoicesEntry: cachedInvoices!,
      };
    }

    const hasBothCached = cachedSubs != null && cachedInvoices != null;
    if (!hasBothCached) {
      const refresh = await this.startOrJoinSourceRefresh(now);
      return this.buildSourcesFromRefresh(refresh, now);
    }

    this.startOrJoinSourceRefresh(now).catch(() => undefined);
    return {
      subs: cachedSubs!.value as NormalizedSubscription[],
      invoices: cachedInvoices!.value as NormalizedInvoice[],
      subsError: null,
      invoicesError: null,
      subsEntry: cachedSubs!,
      invoicesEntry: cachedInvoices!,
    };
  }

  private buildSourcesFromRefresh(
    refresh: SourceRefreshResult,
    now: Date
  ): ResolvedSources {
    const expiresAt = new Date(now.getTime() + this.cacheTtlMs);
    return {
      subs: refresh.subs,
      invoices: refresh.invoices,
      subsError: refresh.subsError,
      invoicesError: refresh.invoicesError,
      subsEntry:
        refresh.subs != null
          ? {
              key: STRIPE_SUBS_CACHE_KEY,
              value: refresh.subs,
              cachedAt: now,
              expiresAt,
            }
          : null,
      invoicesEntry:
        refresh.invoices != null
          ? {
              key: STRIPE_INVOICES_CACHE_KEY,
              value: refresh.invoices,
              cachedAt: now,
              expiresAt,
            }
          : null,
    };
  }

  private startOrJoinSourceRefresh(now: Date): Promise<SourceRefreshResult> {
    if (this.inflightSourceRefresh != null) {
      return this.inflightSourceRefresh;
    }
    const promise = this.runSourceRefresh(now);
    this.inflightSourceRefresh = promise;
    promise
      .catch(() => undefined)
      .finally(() => {
        if (this.inflightSourceRefresh === promise) {
          this.inflightSourceRefresh = null;
        }
      });
    return promise;
  }

  private async runSourceRefresh(now: Date): Promise<SourceRefreshResult> {
    const [subsResult, invoicesResult] = await Promise.allSettled([
      this.fetchAllSubs(),
      this.fetchInvoices(now),
    ]);

    const subs = subsResult.status === 'fulfilled' ? subsResult.value : null;
    const subsError =
      subsResult.status === 'rejected' ? messageOf(subsResult.reason) : null;
    const invoices =
      invoicesResult.status === 'fulfilled' ? invoicesResult.value : null;
    const invoicesError =
      invoicesResult.status === 'rejected'
        ? messageOf(invoicesResult.reason)
        : null;

    const expiresAt = new Date(now.getTime() + this.cacheTtlMs);
    const toCache: BusinessMetricsCacheEntry[] = [];
    if (subs != null) {
      toCache.push({
        key: STRIPE_SUBS_CACHE_KEY,
        value: subs,
        cachedAt: now,
        expiresAt,
      });
    }
    if (invoices != null) {
      toCache.push({
        key: STRIPE_INVOICES_CACHE_KEY,
        value: invoices,
        cachedAt: now,
        expiresAt,
      });
    }
    if (toCache.length > 0) {
      try {
        await this.cacheRepository.upsertMany(toCache);
      } catch (error) {
        console.error('[ops] business source cache upsert failed', error);
      }
    }

    return { subs, invoices, subsError, invoicesError };
  }

  private async loadCacheMap(): Promise<
    Map<BusinessCacheKey, BusinessMetricsCacheEntry>
  > {
    const map = new Map<BusinessCacheKey, BusinessMetricsCacheEntry>();
    try {
      const rows = await this.cacheRepository.loadAll();
      for (const row of rows) {
        map.set(row.key, row);
      }
    } catch (error) {
      console.error('[ops] business metrics cache load failed', error);
    }
    return map;
  }

  private async resolveMetric(
    key: BusinessMetricKey,
    fetcher: () => Promise<unknown>,
    now: Date,
    cachedByKey: Map<BusinessCacheKey, BusinessMetricsCacheEntry>,
    usedEntries: BusinessMetricsCacheEntry[],
    freshEntries: BusinessMetricsCacheEntry[]
  ): Promise<unknown> {
    const existing = cachedByKey.get(key);
    if (existing != null && existing.expiresAt.getTime() > now.getTime()) {
      usedEntries.push(existing);
      return existing.value;
    }
    const value = await fetcher();
    const entry: BusinessMetricsCacheEntry = {
      key,
      value,
      cachedAt: now,
      expiresAt: new Date(now.getTime() + this.cacheTtlMs),
    };
    usedEntries.push(entry);
    freshEntries.push(entry);
    return value;
  }

  private async fetchAllSubs(): Promise<NormalizedSubscription[]> {
    const payloads = await this.subscriptionsRepository.listPayloads();
    const result: NormalizedSubscription[] = [];
    for (const payload of payloads) {
      const sub = parseStripeSubscription(payload);
      if (sub != null) {
        result.push(normalizeSubscription(sub));
      }
    }
    return result;
  }

  // Sales page through two months of Stripe charges, so they refresh in the
  // background the way subscriptions and invoices do: a stale figure is served
  // at once and only a cold start waits on Stripe. A failed fetch caches
  // nothing, so the next request tries again.
  private async resolveSales(
    cachedByKey: Map<BusinessCacheKey, BusinessMetricsCacheEntry>,
    now: Date,
    usedEntries: BusinessMetricsCacheEntry[],
    errors: BusinessMetricError[]
  ): Promise<MonthlySales | null> {
    const cached = cachedByKey.get('sales_monthly');
    // A row written last month holds last month as "this month", so after a
    // restart on the 1st it counts as no row at all and the request waits.
    if (cached != null && isSameSalesMonth(cached.value, now)) {
      if (cached.expiresAt.getTime() <= now.getTime()) {
        this.startOrJoinSalesRefresh(now).catch((error: unknown) => {
          console.error(
            '[ops] sales background refresh failed:',
            messageOf(error)
          );
        });
      }
      usedEntries.push(cached);
      return cached.value as MonthlySales;
    }
    try {
      const entry = await this.startOrJoinSalesRefresh(now);
      usedEntries.push(entry);
      return entry.value as MonthlySales;
    } catch (error) {
      errors.push({ metric: 'sales_monthly', message: messageOf(error) });
      return null;
    }
  }

  // Test helper: lets a test await a background sales refresh.
  async waitForInflightSalesRefresh(): Promise<void> {
    try {
      await this.inflightSalesRefresh;
    } catch {
      // the refresh logs its own failure
    }
  }

  private startOrJoinSalesRefresh(
    now: Date
  ): Promise<BusinessMetricsCacheEntry> {
    if (this.inflightSalesRefresh != null) {
      return this.inflightSalesRefresh;
    }
    const promise = this.runSalesRefresh(now);
    this.inflightSalesRefresh = promise;
    promise
      .catch(() => undefined)
      .finally(() => {
        if (this.inflightSalesRefresh === promise) {
          this.inflightSalesRefresh = null;
        }
      });
    return promise;
  }

  private async runSalesRefresh(now: Date): Promise<BusinessMetricsCacheEntry> {
    const entry: BusinessMetricsCacheEntry = {
      key: 'sales_monthly',
      value: await this.fetchMonthlySales(now),
      cachedAt: now,
      expiresAt: new Date(now.getTime() + this.cacheTtlMs),
    };
    try {
      await this.cacheRepository.upsertMany([entry]);
    } catch (error) {
      console.error('[ops] sales cache upsert failed', error);
    }
    return entry;
  }

  private async fetchMonthlySales(now: Date): Promise<MonthlySales> {
    const stripe = this.stripeFactory();
    const windowStartMs = salesWindowStartMs(now);
    const [charges, oneTimeSales] = await Promise.all([
      this.fetchSaleCharges(stripe, windowStartMs),
      this.fetchOneTimeSales(stripe, windowStartMs - SALES_SESSION_SLACK_MS),
    ]);
    return computeMonthlySales(charges, oneTimeSales, now);
  }

  private async fetchSaleCharges(
    stripe: Stripe,
    sinceMs: number
  ): Promise<SaleCharge[]> {
    const result: SaleCharge[] = [];
    let startingAfter: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const page: StripeTypes.ApiList<StripeTypes.Charge> =
        await stripe.charges.list({
          created: { gte: Math.floor(sinceMs / 1000) },
          limit: STRIPE_PAGE_LIMIT,
          starting_after: startingAfter,
        });
      for (const charge of page.data) {
        if (charge.status !== 'succeeded') continue;
        result.push({
          createdMs: charge.created * 1000,
          amountCents: charge.amount,
          refundedCents: charge.amount_refunded,
          currency: charge.currency,
          paymentIntentId: idOf(charge.payment_intent),
        });
      }
      hasMore = page.has_more === true && page.data.length > 0;
      startingAfter = hasMore ? page.data[page.data.length - 1].id : undefined;
    }
    return result;
  }

  private async fetchOneTimeSales(
    stripe: Stripe,
    sinceMs: number
  ): Promise<Map<string, OneTimeSale>> {
    const result = new Map<string, OneTimeSale>();
    let startingAfter: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const page: StripeTypes.ApiList<StripeTypes.Checkout.Session> =
        await stripe.checkout.sessions.list({
          created: { gte: Math.floor(sinceMs / 1000) },
          status: 'complete',
          limit: STRIPE_PAGE_LIMIT,
          starting_after: startingAfter,
        });
      for (const session of page.data) {
        const paymentIntentId = idOf(session.payment_intent);
        const sale = oneTimeSaleFromCheckoutSession(session);
        if (paymentIntentId == null || sale == null) continue;
        result.set(paymentIntentId, sale);
      }
      hasMore = page.has_more === true && page.data.length > 0;
      startingAfter = hasMore ? page.data[page.data.length - 1].id : undefined;
    }
    return result;
  }

  private async fetchInvoices(now: Date): Promise<NormalizedInvoice[]> {
    const stripe = this.stripeFactory();
    const since = epochSecondsDaysAgo(now, FAILED_INVOICES_LOOKBACK_DAYS);
    const result: NormalizedInvoice[] = [];
    let startingAfter: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const page: StripeTypes.ApiList<StripeTypes.Invoice> =
        await stripe.invoices.list({
          collection_method: 'charge_automatically',
          created: { gte: since },
          limit: STRIPE_PAGE_LIMIT,
          starting_after: startingAfter,
        });
      for (const invoice of page.data) {
        result.push(normalizeInvoice(invoice));
      }
      hasMore = page.has_more === true && page.data.length > 0;
      startingAfter = hasMore ? page.data[page.data.length - 1].id : undefined;
    }
    return result;
  }
}

const isSameSalesMonth = (value: unknown, now: Date): boolean => {
  const start = (value as MonthlySales | null)?.this_month?.start;
  return start === new Date(startOfMonthUtcMs(now)).toISOString();
};

const idOf = (value: string | { id: string } | null): string | null => {
  if (value == null) return null;
  return typeof value === 'string' ? value : value.id;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const computeCacheAgeSeconds = (
  entries: BusinessMetricsCacheEntry[],
  now: Date
): number => {
  if (entries.length === 0) return 0;
  let oldest = now.getTime();
  for (const entry of entries) {
    const t = entry.cachedAt.getTime();
    if (t < oldest) oldest = t;
  }
  return Math.max(0, Math.floor((now.getTime() - oldest) / 1000));
};

const parseStripeSubscription = (
  payload: unknown
): StripeTypes.Subscription | null => {
  let value: unknown = payload;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (value == null || typeof value !== 'object') {
    return null;
  }
  const candidate = value as {
    id?: unknown;
    status?: unknown;
    created?: unknown;
  };
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.status !== 'string' ||
    typeof candidate.created !== 'number'
  ) {
    return null;
  }
  return value as StripeTypes.Subscription;
};

const normalizeSubscription = (
  sub: StripeTypes.Subscription
): NormalizedSubscription => {
  const canceledAt = sub.canceled_at ?? null;
  const endedAt = sub.ended_at ?? null;
  const effectiveEnd = endedAt ?? canceledAt;
  return {
    id: sub.id,
    status: sub.status,
    createdMs: sub.created * 1000,
    inactiveFromMs: effectiveEnd != null ? effectiveEnd * 1000 : null,
    endedMs: endedAt != null ? endedAt * 1000 : null,
    canceledMs: canceledAt != null ? canceledAt * 1000 : null,
    cancelReason: sub.cancellation_details?.reason ?? null,
    tier: tierLabelForSubscription(sub),
    monthlyCents: monthlyCentsForSubscription(sub),
    paused: isPaused(sub),
  };
};

const INTERVAL_SHORT: Record<string, string> = {
  day: 'day',
  week: 'wk',
  month: 'mo',
  year: 'yr',
};

// "$7.99/mo", "$2/mo", "$64/yr" — the price, not the Stripe product id, so
// the ops page reads without a lookup table and nothing prod-specific ships.
const tierLabelForSubscription = (
  subscription: StripeTypes.Subscription
): string => {
  const price = subscription.items?.data?.[0]?.price;
  const unitAmount = price?.unit_amount;
  const interval = price?.recurring?.interval;
  if (unitAmount == null || interval == null) {
    return 'other';
  }
  const dollars = unitAmount / 100;
  const amount = Number.isInteger(dollars)
    ? String(dollars)
    : dollars.toFixed(2);
  return `$${amount}/${INTERVAL_SHORT[interval] ?? interval}`;
};

const normalizeInvoice = (invoice: StripeTypes.Invoice): NormalizedInvoice => ({
  id: invoice.id ?? '',
  status: invoice.status ?? '',
  attemptCount: invoice.attempt_count ?? 0,
  createdMs: invoice.created != null ? invoice.created * 1000 : 0,
});

const isPayingHistorical = (status: string): boolean => status !== 'trialing';

const isActiveNow = (status: string): boolean =>
  status === 'active' || status === 'past_due' || status === 'unpaid';

const isActiveToday = (sub: NormalizedSubscription, nowMs: number): boolean => {
  if (sub.createdMs > nowMs) return false;
  if (sub.inactiveFromMs != null && sub.inactiveFromMs <= nowMs) return false;
  if (sub.paused) return false;
  return isActiveNow(sub.status);
};

const wasActiveOn = (sub: NormalizedSubscription, atMs: number): boolean => {
  if (sub.createdMs > atMs) return false;
  if (sub.inactiveFromMs != null && sub.inactiveFromMs <= atMs) return false;
  if (sub.paused) return false;
  return isPayingHistorical(sub.status);
};

// Churn's base: a cancel still running is a paying subscriber until ended_at,
// so it stays in the denominator the way it stays out of the numerator.
const isChurnBase = (
  sub: NormalizedSubscription,
  atMs: number,
  statusCounts: (status: string) => boolean
): boolean => {
  if (sub.createdMs > atMs) return false;
  if (sub.endedMs != null && sub.endedMs <= atMs) return false;
  if (sub.paused) return false;
  return statusCounts(sub.status);
};

const isChurnBaseToday = (sub: NormalizedSubscription, nowMs: number) =>
  isChurnBase(sub, nowMs, isActiveNow);

const wasChurnBaseOn = (sub: NormalizedSubscription, atMs: number) =>
  isChurnBase(sub, atMs, isPayingHistorical);

const isPayingToday = (sub: NormalizedSubscription, nowMs: number): boolean =>
  sub.status === 'active' && isActiveToday(sub, nowMs);

const computeMrrUsd = (subs: NormalizedSubscription[], now: Date): number => {
  let cents = 0;
  for (const sub of subs) {
    if (isPayingToday(sub, now.getTime())) {
      cents += sub.monthlyCents;
    }
  }
  return cents / 100;
};

const computeActiveCount = (
  subs: NormalizedSubscription[],
  now: Date
): number => {
  let count = 0;
  for (const sub of subs) {
    if (isActiveToday(sub, now.getTime())) {
      count += 1;
    }
  }
  return count;
};

const computeNetNewMrrMtdUsd = (
  subs: NormalizedSubscription[],
  now: Date
): number => {
  const startMs = startOfMonthUtcMs(now);
  let cents = 0;
  for (const sub of subs) {
    if (sub.createdMs >= startMs && isPayingHistorical(sub.status)) {
      cents += sub.monthlyCents;
    }
  }
  return cents / 100;
};

const computeNewPaidConversions7d = (
  subs: NormalizedSubscription[],
  now: Date
): number => {
  const sinceMs = now.getTime() - 7 * SECONDS_PER_DAY * 1000;
  let count = 0;
  for (const sub of subs) {
    if (sub.createdMs >= sinceMs && isPayingHistorical(sub.status)) {
      count += 1;
    }
  }
  return count;
};

const computeNewPaidConversionsPrior28d = (
  subs: NormalizedSubscription[],
  now: Date
): number => {
  const untilMs = now.getTime() - 7 * SECONDS_PER_DAY * 1000;
  const sinceMs = untilMs - 28 * SECONDS_PER_DAY * 1000;
  return subs.filter(
    (sub) =>
      sub.createdMs >= sinceMs &&
      sub.createdMs < untilMs &&
      isPayingHistorical(sub.status)
  ).length;
};

const computeChurn30dPct = (
  subs: NormalizedSubscription[],
  now: Date
): number => {
  const sinceMs = now.getTime() - 30 * SECONDS_PER_DAY * 1000;
  let canceled = 0;
  let active = 0;
  for (const sub of subs) {
    if (sub.endedMs != null && sub.endedMs >= sinceMs) {
      canceled += 1;
    }
    if (isChurnBaseToday(sub, now.getTime())) {
      active += 1;
    }
  }
  if (active === 0) return 0;
  return (canceled / active) * 100;
};

const churnedInWindow = (
  subs: NormalizedSubscription[],
  startMs: number,
  endMs: number
): NormalizedSubscription[] =>
  subs.filter(
    (sub) =>
      sub.endedMs != null && sub.endedMs >= startMs && sub.endedMs < endMs
  );

const scheduledInWindow = (
  subs: NormalizedSubscription[],
  startMs: number,
  endMs: number
): NormalizedSubscription[] =>
  subs.filter(
    (sub) =>
      sub.endedMs == null &&
      sub.canceledMs != null &&
      sub.canceledMs >= startMs &&
      sub.canceledMs < endMs
  );

const churnBaseCountAt = (
  subs: NormalizedSubscription[],
  atMs: number
): number => subs.filter((sub) => wasChurnBaseOn(sub, atMs)).length;

const ratePct = (churned: number, active: number): number | null =>
  active === 0 ? null : (churned / active) * 100;

const computeChurnBreakdown = (
  subs: NormalizedSubscription[],
  now: Date
): ChurnBreakdown => {
  const nowMs = now.getTime();
  const windowMs = 30 * SECONDS_PER_DAY * 1000;
  const windowStart = nowMs - windowMs;
  const churned = churnedInWindow(subs, windowStart, nowMs + 1);

  const byTier = new Map<string, ChurnTierPoint>();
  for (const sub of subs) {
    if (!isChurnBaseToday(sub, nowMs)) continue;
    const point = byTier.get(sub.tier) ?? {
      tier: sub.tier,
      churned: 0,
      active: 0,
    };
    point.active += 1;
    byTier.set(sub.tier, point);
  }
  for (const sub of churned) {
    const point = byTier.get(sub.tier) ?? {
      tier: sub.tier,
      churned: 0,
      active: 0,
    };
    point.churned += 1;
    byTier.set(sub.tier, point);
  }

  const trailingChurned = churnedInWindow(
    subs,
    windowStart - 3 * windowMs,
    windowStart
  ).length;
  const lastYearEnd = nowMs - 365 * SECONDS_PER_DAY * 1000;
  const lastYearChurned = churnedInWindow(
    subs,
    lastYearEnd - windowMs,
    lastYearEnd
  ).length;

  return {
    churned: churned.length,
    ended: churned.length,
    scheduled: scheduledInWindow(subs, windowStart, nowMs + 1).length,
    voluntary: churned.filter((sub) => sub.cancelReason !== 'payment_failed')
      .length,
    payment_failed: churned.filter(
      (sub) => sub.cancelReason === 'payment_failed'
    ).length,
    trailing_90d_avg_pct: ratePct(
      trailingChurned / 3,
      churnBaseCountAt(subs, windowStart)
    ),
    same_period_last_year_pct: ratePct(
      lastYearChurned,
      churnBaseCountAt(subs, lastYearEnd)
    ),
    by_tier: [...byTier.values()].sort((a, b) => b.churned - a.churned),
  };
};

const computeFailedPayments7d = (
  invoices: NormalizedInvoice[],
  now: Date
): number => {
  const sinceMs = now.getTime() - 7 * SECONDS_PER_DAY * 1000;
  let count = 0;
  for (const invoice of invoices) {
    if (
      invoice.createdMs >= sinceMs &&
      invoice.status === 'open' &&
      invoice.attemptCount > 0
    ) {
      count += 1;
    }
  }
  return count;
};

const computeMrrTimeseries = (
  subs: NormalizedSubscription[],
  now: Date
): MrrTimeseriesPoint[] => {
  const days = lastNDayBucketsUtc(now, MRR_HISTORY_DAYS);
  return days.map((dayMs) => {
    let cents = 0;
    for (const sub of subs) {
      if (wasActiveOn(sub, dayMs)) {
        cents += sub.monthlyCents;
      }
    }
    return { t: isoDate(dayMs), mrr_usd: cents / 100 };
  });
};

const computeActiveSubsTimeseries = (
  subs: NormalizedSubscription[],
  now: Date
): ActiveSubsTimeseriesPoint[] => {
  const days = lastNDayBucketsUtc(now, MRR_HISTORY_DAYS);
  return days.map((dayMs) => {
    let count = 0;
    for (const sub of subs) {
      if (wasActiveOn(sub, dayMs)) {
        count += 1;
      }
    }
    return { t: isoDate(dayMs), active_paying_subs: count };
  });
};

const computeConversionsChurnWeekly = (
  subs: NormalizedSubscription[],
  now: Date
): ConversionsChurnWeekPoint[] => {
  const weekStarts = lastNIsoWeekStartsUtc(now, WEEKLY_HISTORY_WEEKS);
  const weekIndex = new Map<number, ConversionsChurnWeekPoint>();
  for (const startMs of weekStarts) {
    weekIndex.set(startMs, {
      week: isoDate(startMs),
      new_paying: 0,
      churned: 0,
      ended: 0,
      scheduled: 0,
    });
  }
  const earliestStart = weekStarts[0];
  const lastStart = weekStarts[weekStarts.length - 1];
  const weekEnd = lastStart + 7 * SECONDS_PER_DAY * 1000;

  for (const sub of subs) {
    if (
      sub.createdMs >= earliestStart &&
      sub.createdMs < weekEnd &&
      isPayingHistorical(sub.status)
    ) {
      const bucket = isoWeekStartUtcMs(sub.createdMs);
      const row = weekIndex.get(bucket);
      if (row != null) row.new_paying += 1;
    }
    if (
      sub.endedMs != null &&
      sub.endedMs >= earliestStart &&
      sub.endedMs < weekEnd
    ) {
      const row = weekIndex.get(isoWeekStartUtcMs(sub.endedMs));
      if (row != null) {
        row.churned += 1;
        row.ended = (row.ended ?? 0) + 1;
      }
    }
    if (
      sub.endedMs == null &&
      sub.canceledMs != null &&
      sub.canceledMs >= earliestStart &&
      sub.canceledMs < weekEnd
    ) {
      const row = weekIndex.get(isoWeekStartUtcMs(sub.canceledMs));
      if (row != null) row.scheduled = (row.scheduled ?? 0) + 1;
    }
  }

  return weekStarts.map(
    (startMs) => weekIndex.get(startMs) as ConversionsChurnWeekPoint
  );
};

const computeFailedPaymentsWeekly = (
  invoices: NormalizedInvoice[],
  now: Date
): FailedPaymentsWeekPoint[] => {
  const weekStarts = lastNIsoWeekStartsUtc(now, WEEKLY_HISTORY_WEEKS);
  const weekIndex = new Map<number, FailedPaymentsWeekPoint>();
  for (const startMs of weekStarts) {
    weekIndex.set(startMs, { week: isoDate(startMs), count: 0 });
  }
  const earliestStart = weekStarts[0];
  const lastStart = weekStarts[weekStarts.length - 1];
  const weekEnd = lastStart + 7 * SECONDS_PER_DAY * 1000;

  for (const invoice of invoices) {
    if (
      invoice.status === 'open' &&
      invoice.attemptCount > 0 &&
      invoice.createdMs >= earliestStart &&
      invoice.createdMs < weekEnd
    ) {
      const bucket = isoWeekStartUtcMs(invoice.createdMs);
      const row = weekIndex.get(bucket);
      if (row != null) row.count += 1;
    }
  }

  return weekStarts.map(
    (startMs) => weekIndex.get(startMs) as FailedPaymentsWeekPoint
  );
};

const monthlyCentsForSubscription = (
  subscription: StripeTypes.Subscription
): number => {
  const items = subscription.items?.data ?? [];
  let total = 0;
  for (const item of items) {
    const price = item.price;
    const recurring = price?.recurring;
    if (recurring == null) {
      continue;
    }
    const unitAmount = price?.unit_amount;
    if (unitAmount == null) {
      continue;
    }
    const quantity = item.quantity ?? 1;
    const intervalCount = recurring.interval_count ?? 1;
    const factor = INTERVAL_TO_MONTHLY_FACTOR[recurring.interval];
    if (factor == null) {
      continue;
    }
    total += (unitAmount * quantity * factor) / intervalCount;
  }
  return total;
};

const startOfMonthUtcMs = (now: Date): number =>
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0);

const epochSecondsDaysAgo = (now: Date, days: number): number =>
  Math.floor(now.getTime() / 1000) - days * SECONDS_PER_DAY;

const startOfDayUtcMs = (atMs: number): number => {
  const d = new Date(atMs);
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    0,
    0,
    0,
    0
  );
};

const lastNDayBucketsUtc = (now: Date, n: number): number[] => {
  const todayStart = startOfDayUtcMs(now.getTime());
  const result: number[] = [];
  for (let offset = n - 1; offset >= 0; offset -= 1) {
    result.push(todayStart - offset * SECONDS_PER_DAY * 1000);
  }
  return result;
};

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const isoWeekStartUtcMs = (atMs: number): number => {
  const dayStart = startOfDayUtcMs(atMs);
  const dow = new Date(dayStart).getUTCDay();
  const daysSinceMonday = (dow + 6) % 7;
  return dayStart - daysSinceMonday * SECONDS_PER_DAY * 1000;
};

const lastNIsoWeekStartsUtc = (now: Date, n: number): number[] => {
  const currentWeekStart = isoWeekStartUtcMs(now.getTime());
  const result: number[] = [];
  for (let offset = n - 1; offset >= 0; offset -= 1) {
    result.push(currentWeekStart - offset * 7 * SECONDS_PER_DAY * 1000);
  }
  return result;
};

export default BusinessMetricsService;
