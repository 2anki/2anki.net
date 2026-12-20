import type {
  BusinessMetricKey,
  BusinessMetricsResponse,
  ConversionsChurnWeekPoint,
  MonthlySales,
  PassSalesCounts,
} from '../../types/ops/BusinessMetrics';
import type { PaidValueMonitorResponse } from './PaidValueMonitorService';
import { TRAILING_WEEKS } from './todayThresholds';
import type {
  CurrencySales,
  Figure,
  PaidNoDeckFigures,
  SalesFigures,
  SubscriptionFigures,
  WeekComparison,
  WeeklyOpsFigures,
} from './weeklyOpsReport';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export interface WeeklyOpsSources {
  businessMetrics: () => Promise<BusinessMetricsResponse>;
  passSalesBetween: (start: Date, end: Date) => Promise<PassSalesCounts>;
  paidValue: (since: Date, until: Date) => Promise<PaidValueMonitorResponse>;
}

type Settled<T> = { ok: true; value: T } | { ok: false; reason: string };

const reasonOf = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? `${error.name} ${code}` : error.name;
};

async function settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

const unavailable = <T>(source: string, reason: string): Figure<T> => ({
  available: false,
  source,
  reason,
});

const mean = (values: number[]): number =>
  values.reduce((sum, n) => sum + n, 0) / values.length;

const passTotal = (sales: PassSalesCounts): number =>
  sales.day_passes + sales.week_passes + sales.semester_passes;

const errorFor = (
  business: BusinessMetricsResponse,
  metric: BusinessMetricKey
): string =>
  business.errors?.find((error) => error.metric === metric)?.message ??
  'no data';

function subscriptionFigures(
  points: ConversionsChurnWeekPoint[],
  week: string
): Figure<SubscriptionFigures> {
  const source = 'Stripe subscriptions';
  const index = points.findIndex((point) => point.week === week);
  if (index < TRAILING_WEEKS) {
    return unavailable(
      source,
      `fewer than ${TRAILING_WEEKS} earlier weeks in the series`
    );
  }
  const window = points.slice(index - TRAILING_WEEKS, index + 1);
  if (window.some((point) => point.ended == null || point.scheduled == null)) {
    return unavailable(source, 'ended and pending churn missing');
  }
  const prior = window.slice(0, TRAILING_WEEKS);
  const current = window[TRAILING_WEEKS];
  return {
    available: true,
    value: {
      newPaying: {
        lastWeek: current.new_paying,
        average: mean(prior.map((point) => point.new_paying)),
      },
      ended: {
        lastWeek: current.ended ?? 0,
        average: mean(prior.map((point) => point.ended ?? 0)),
      },
      stillRunningCancels: current.scheduled ?? 0,
    },
  };
}

function salesFigures(sales: MonthlySales): SalesFigures {
  const lastMonthByCurrency = new Map(
    sales.last_month_to_date.by_currency.map((row) => [
      row.currency,
      row.total_cents,
    ])
  );
  const thisMonthByCurrency = new Map(
    sales.this_month.by_currency.map((row) => [row.currency, row.total_cents])
  );
  const currencies = [
    ...new Set([...thisMonthByCurrency.keys(), ...lastMonthByCurrency.keys()]),
  ];
  const rows: CurrencySales[] = currencies.map((currency) => ({
    currency,
    thisMonthCents: thisMonthByCurrency.get(currency) ?? 0,
    lastMonthToDateCents: lastMonthByCurrency.get(currency) ?? 0,
  }));
  const daysIntoMonth = Math.floor(
    (Date.parse(sales.this_month.end) - Date.parse(sales.this_month.start)) /
      DAY_MS
  );
  return { daysIntoMonth, currencies: rows };
}

function businessFigures(
  business: Settled<BusinessMetricsResponse>,
  week: string
): Pick<WeeklyOpsFigures, 'subscriptions' | 'sales'> {
  if (!business.ok) {
    return {
      subscriptions: unavailable('business metrics', business.reason),
      sales: unavailable('business metrics', business.reason),
    };
  }
  const metrics = business.value;
  const points = metrics.conversions_vs_churn_weekly;
  const sales = metrics.sales_monthly;
  return {
    subscriptions:
      points == null
        ? unavailable(
            'Stripe subscriptions',
            errorFor(metrics, 'conversions_vs_churn_weekly')
          )
        : subscriptionFigures(points, week),
    sales:
      sales == null
        ? unavailable('Stripe sales', errorFor(metrics, 'sales_monthly'))
        : { available: true, value: salesFigures(sales) },
  };
}

const noDeckCounts = (
  status: PaidValueMonitorResponse
): { tried: number; never: number } => {
  const groups = [
    status.passes,
    status.claimedAnonymousPasses,
    status.newSubscriptions,
  ];
  return {
    tried: groups.reduce((sum, group) => sum + group.zeroValueTried, 0),
    never: groups.reduce((sum, group) => sum + group.zeroValueNeverTried, 0),
  };
};

const compare = (lastWeek: number, prior: number[]): WeekComparison => ({
  lastWeek,
  average: mean(prior),
});

export class WeeklyOpsFiguresService {
  constructor(private readonly sources: WeeklyOpsSources) {}

  async collect(weekStart: Date): Promise<WeeklyOpsFigures> {
    const week = weekStart.toISOString().slice(0, 10);
    const [business, passSales, paidNoDeck] = await Promise.all([
      settle(() => this.sources.businessMetrics()),
      settle(() => this.passSalesFigures(weekStart)),
      settle(() => this.paidNoDeckFigures(weekStart)),
    ]);
    return {
      week,
      ...businessFigures(business, week),
      passSales: passSales.ok
        ? { available: true, value: passSales.value }
        : unavailable('pass sales', passSales.reason),
      paidNoDeck: paidNoDeck.ok
        ? { available: true, value: paidNoDeck.value }
        : unavailable('paid value monitor', paidNoDeck.reason),
    };
  }

  private async passSalesFigures(weekStart: Date): Promise<WeekComparison> {
    const startMs = weekStart.getTime();
    const [week, prior] = await Promise.all([
      this.sources.passSalesBetween(weekStart, new Date(startMs + WEEK_MS)),
      this.sources.passSalesBetween(
        new Date(startMs - TRAILING_WEEKS * WEEK_MS),
        weekStart
      ),
    ]);
    return {
      lastWeek: passTotal(week),
      average: passTotal(prior) / TRAILING_WEEKS,
    };
  }

  private async paidNoDeckFigures(weekStart: Date): Promise<PaidNoDeckFigures> {
    const startMs = weekStart.getTime();
    const weeks = await Promise.all(
      Array.from({ length: TRAILING_WEEKS + 1 }, (_, back) => {
        const since = startMs - back * WEEK_MS;
        return this.sources.paidValue(
          new Date(since),
          new Date(since + WEEK_MS)
        );
      })
    );
    const [current, ...prior] = weeks.map(noDeckCounts);
    return {
      triedAndFailed: compare(
        current.tried,
        prior.map((counts) => counts.tried)
      ),
      neverTried: compare(
        current.never,
        prior.map((counts) => counts.never)
      ),
    };
  }
}
