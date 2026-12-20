import { RED_MISS_RATIO, TRAILING_WEEKS } from './todayThresholds';

const OPS_BASE_URL = 'https://2anki.net/ops';

export const MIN_COUNT_GAP = 2;

export const MIN_SALES_DAYS = 7;

export type Figure<T> =
  | { available: true; value: T }
  | { available: false; source: string; reason: string };

export interface WeekComparison {
  lastWeek: number;
  average: number;
}

export interface SubscriptionFigures {
  newPaying: WeekComparison;
  ended: WeekComparison;
  stillRunningCancels: number;
}

export interface CurrencySales {
  currency: string;
  thisMonthCents: number;
  lastMonthToDateCents: number;
}

export interface SalesFigures {
  daysIntoMonth: number;
  currencies: CurrencySales[];
}

export interface PaidNoDeckFigures {
  triedAndFailed: WeekComparison;
  neverTried: WeekComparison;
}

export interface WeeklyOpsFigures {
  week: string;
  subscriptions: Figure<SubscriptionFigures>;
  sales: Figure<SalesFigures>;
  passSales: Figure<WeekComparison>;
  paidNoDeck: Figure<PaidNoDeckFigures>;
}

export type NextStepRule =
  | 'source_unavailable'
  | 'subscriptions_ended'
  | 'new_paying'
  | 'pass_sales'
  | 'monthly_sales'
  | 'none';

export interface NextStep {
  rule: NextStepRule;
  text: string;
}

export interface WeeklyOpsEmail {
  subject: string;
  body: string;
  nextStep: NextStep;
}

type Direction = 'higher_is_better' | 'lower_is_better';

export function isQuarterOff(
  comparison: WeekComparison,
  direction: Direction
): boolean {
  const gap =
    direction === 'higher_is_better'
      ? comparison.average - comparison.lastWeek
      : comparison.lastWeek - comparison.average;
  return gap >= MIN_COUNT_GAP && gap > comparison.average * RED_MISS_RATIO;
}

const formatCount = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(1);

const formatMoney = (cents: number, currency: string): string =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(cents / 100);

const againstAverage = (comparison: WeekComparison): string =>
  `${formatCount(comparison.lastWeek)} (average ${formatCount(comparison.average)})`;

const unavailable = (figure: { source: string; reason: string }): string =>
  `unavailable (${figure.source}: ${figure.reason})`;

const primarySales = (sales: CurrencySales[]): CurrencySales | undefined =>
  sales.find((row) => row.currency.toLowerCase() === 'usd') ?? sales[0];

const salesBehind = (row: CurrencySales): boolean =>
  row.lastMonthToDateCents > 0 &&
  row.lastMonthToDateCents - row.thisMonthCents >
    row.lastMonthToDateCents * RED_MISS_RATIO;

export function nextStepFor(figures: WeeklyOpsFigures): NextStep {
  const missing = [
    figures.subscriptions,
    figures.sales,
    figures.passSales,
    figures.paidNoDeck,
  ].find((figure) => !figure.available);
  if (missing != null && !missing.available) {
    return {
      rule: 'source_unavailable',
      text: `Find out why ${missing.source} was unavailable (${missing.reason}). The numbers below are incomplete until it is back.`,
    };
  }

  const { subscriptions, sales, passSales } = figures;
  if (
    subscriptions.available &&
    isQuarterOff(subscriptions.value.ended, 'lower_is_better')
  ) {
    return {
      rule: 'subscriptions_ended',
      text: `Ended subscriptions: ${againstAverage(subscriptions.value.ended)}. Read the cancellation reasons: ${OPS_BASE_URL}/business#cancellations`,
    };
  }
  if (
    subscriptions.available &&
    isQuarterOff(subscriptions.value.newPaying, 'higher_is_better')
  ) {
    return {
      rule: 'new_paying',
      text: `New paying subscriptions: ${againstAverage(subscriptions.value.newPaying)}. Check the subscription checkout: ${OPS_BASE_URL}/business#revenue`,
    };
  }
  if (
    passSales.available &&
    isQuarterOff(passSales.value, 'higher_is_better')
  ) {
    return {
      rule: 'pass_sales',
      text: `Pass sales: ${againstAverage(passSales.value)}. Check the pass checkout: ${OPS_BASE_URL}/business#revenue`,
    };
  }
  const usd =
    sales.available && sales.value.daysIntoMonth >= MIN_SALES_DAYS
      ? primarySales(sales.value.currencies)
      : undefined;
  if (usd != null && salesBehind(usd)) {
    return {
      rule: 'monthly_sales',
      text: `Sales this month are more than a quarter behind last month by the same day. Read the revenue breakdown: ${OPS_BASE_URL}/business#revenue`,
    };
  }
  return {
    rule: 'none',
    text: 'Nothing is more than a quarter off its average. No ops action this week.',
  };
}

const salesChange = (row: CurrencySales): string => {
  if (row.lastMonthToDateCents === 0) {
    return '';
  }
  const pct = Math.round(
    ((row.thisMonthCents - row.lastMonthToDateCents) /
      row.lastMonthToDateCents) *
      100
  );
  if (pct === 0) {
    return ', level';
  }
  return pct > 0 ? `, ${pct}% ahead` : `, ${Math.abs(pct)}% behind`;
};

const salesLines = (sales: Figure<SalesFigures>): string[] => {
  if (!sales.available) {
    return [`This month so far: ${unavailable(sales)}`];
  }
  if (sales.value.currencies.length === 0) {
    return ['This month so far: no sales yet, none by this day last month'];
  }
  return sales.value.currencies.map(
    (row) =>
      `This month so far: ${formatMoney(row.thisMonthCents, row.currency)} (last month by the same day ${formatMoney(row.lastMonthToDateCents, row.currency)}${salesChange(row)})`
  );
};

const subscriptionLines = (
  subscriptions: Figure<SubscriptionFigures>
): string[] => {
  if (!subscriptions.available) {
    return [
      `New paying: ${unavailable(subscriptions)}`,
      `Ended: ${unavailable(subscriptions)}`,
    ];
  }
  const { newPaying, ended, stillRunningCancels } = subscriptions.value;
  return [
    `New paying: ${againstAverage(newPaying)}`,
    `Ended: ${againstAverage(ended)}`,
    `Canceled, still running to period end: ${stillRunningCancels}`,
  ];
};

const paidNoDeckLines = (paidNoDeck: Figure<PaidNoDeckFigures>): string[] => {
  if (!paidNoDeck.available) {
    return [
      `Tried and failed: ${unavailable(paidNoDeck)}`,
      `Never tried: ${unavailable(paidNoDeck)}`,
    ];
  }
  return [
    `Tried and failed: ${againstAverage(paidNoDeck.value.triedAndFailed)}`,
    `Never tried: ${againstAverage(paidNoDeck.value.neverTried)}`,
  ];
};

export function renderWeeklyOpsEmail(
  figures: WeeklyOpsFigures
): WeeklyOpsEmail {
  const nextStep = nextStepFor(figures);
  const passSalesLine = figures.passSales.available
    ? `Pass sales: ${againstAverage(figures.passSales.value)}`
    : `Pass sales: ${unavailable(figures.passSales)}`;
  const body = [
    `Week of ${figures.week}, Monday to Sunday UTC. Averages are the ${TRAILING_WEEKS} weeks before it.`,
    '',
    `Do this next: ${nextStep.text}`,
    '',
    'Subscriptions',
    ...subscriptionLines(figures.subscriptions),
    '',
    'Sales',
    ...salesLines(figures.sales),
    passSalesLine,
    '',
    'Paid users with no successful deck',
    'Counts every pass running during the week, so a long pass repeats each week. This line never sets the next step.',
    ...paidNoDeckLines(figures.paidNoDeck),
    '',
    'The 2anki Team',
  ].join('\n');
  return {
    subject: `2anki week of ${figures.week}`,
    body,
    nextStep,
  };
}
