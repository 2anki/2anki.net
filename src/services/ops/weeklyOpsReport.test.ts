import {
  isQuarterOff,
  nextStepFor,
  renderWeeklyOpsEmail,
  WeeklyOpsFigures,
} from './weeklyOpsReport';

const DASH_TELLS = /[–—]| - /;

const steady = (lastWeek: number, average = lastWeek) => ({
  lastWeek,
  average,
});

const figures = (
  overrides: Partial<WeeklyOpsFigures> = {}
): WeeklyOpsFigures => ({
  week: '2026-11-30',
  subscriptions: {
    available: true,
    value: {
      newPaying: steady(12, 10.5),
      ended: steady(6, 5.25),
      stillRunningCancels: 4,
    },
  },
  sales: {
    available: true,
    value: {
      daysIntoMonth: 14,
      currencies: [
        {
          currency: 'usd',
          thisMonthCents: 123_400,
          lastMonthToDateCents: 110_000,
        },
      ],
    },
  },
  passSales: { available: true, value: steady(20, 18.5) },
  paidNoDeck: {
    available: true,
    value: { triedAndFailed: steady(2, 1.75), neverTried: steady(5, 5) },
  },
  ...overrides,
});

describe('isQuarterOff', () => {
  it.each([
    [steady(7, 10), 'higher_is_better', true],
    [steady(8, 10), 'higher_is_better', false],
    [steady(13, 10), 'lower_is_better', true],
    [steady(12, 10), 'lower_is_better', false],
    [steady(1, 0), 'lower_is_better', false],
    [steady(2, 0), 'lower_is_better', true],
    [steady(0, 1.5), 'higher_is_better', false],
  ] as const)('%j %s is %s', (comparison, direction, expected) => {
    expect(isQuarterOff(comparison, direction)).toBe(expected);
  });
});

describe('renderWeeklyOpsEmail', () => {
  it('puts each number beside its four-week average, with the next step first', () => {
    const email = renderWeeklyOpsEmail(figures());

    expect(email.subject).toBe('2anki week of 2026-11-30');
    expect(email.body.split('\n')).toEqual([
      'Week of 2026-11-30, Monday to Sunday UTC. Averages are the 4 weeks before it.',
      '',
      'Do this next: Nothing is more than a quarter off its average. No ops action this week.',
      '',
      'Subscriptions',
      'New paying: 12 (average 10.5)',
      'Ended: 6 (average 5.3)',
      'Canceled, still running to period end: 4',
      '',
      'Sales',
      'This month so far: $1,234.00 (last month by the same day $1,100.00, 12% ahead)',
      'Pass sales: 20 (average 18.5)',
      '',
      'Paid users with no successful deck',
      'Tried and failed: 2 (average 1.8)',
      'Never tried: 5 (average 5)',
      '',
      'The 2anki Team',
    ]);
  });

  it('names the source and reason in place of a number it could not read', () => {
    const email = renderWeeklyOpsEmail(
      figures({
        subscriptions: {
          available: false,
          source: 'Stripe subscriptions',
          reason: 'timed out',
        },
      })
    );

    expect(email.body).toContain(
      'New paying: unavailable (Stripe subscriptions: timed out)'
    );
    expect(email.body).toContain(
      'Ended: unavailable (Stripe subscriptions: timed out)'
    );
    expect(email.nextStep).toBe(
      'Find out why Stripe subscriptions was unavailable (timed out). The numbers below are incomplete until it is back.'
    );
  });

  it('writes a sales drop in words, so the copy carries no dash', () => {
    const email = renderWeeklyOpsEmail(
      figures({
        sales: {
          available: true,
          value: {
            daysIntoMonth: 14,
            currencies: [
              {
                currency: 'usd',
                thisMonthCents: 50_000,
                lastMonthToDateCents: 100_000,
              },
            ],
          },
        },
      })
    );

    expect(email.body).toContain(
      'This month so far: $500.00 (last month by the same day $1,000.00, 50% behind)'
    );
    expect(email.body).not.toMatch(DASH_TELLS);
  });
});

describe('nextStepFor', () => {
  const offs: Array<[string, Partial<WeeklyOpsFigures>, string]> = [
    [
      'paid users who tried and got no deck',
      {
        paidNoDeck: {
          available: true,
          value: { triedAndFailed: steady(9, 3), neverTried: steady(20, 4) },
        },
      },
      'Paid users who tried and got no deck: 9 (average 3). Read their failed conversions: https://2anki.net/ops/business#paid-value',
    ],
    [
      'ended subscriptions',
      {
        subscriptions: {
          available: true,
          value: {
            newPaying: steady(2, 10),
            ended: steady(11, 5),
            stillRunningCancels: 0,
          },
        },
      },
      'Ended subscriptions: 11 (average 5). Read the cancellation reasons: https://2anki.net/ops/business#cancellations',
    ],
    [
      'new paying subscriptions',
      {
        subscriptions: {
          available: true,
          value: {
            newPaying: steady(2, 10),
            ended: steady(5, 5),
            stillRunningCancels: 30,
          },
        },
        passSales: { available: true, value: steady(1, 20) },
      },
      'New paying subscriptions: 2 (average 10). Check the subscription checkout: https://2anki.net/ops/business#revenue',
    ],
    [
      'pass sales',
      { passSales: { available: true, value: steady(10, 20) } },
      'Pass sales: 10 (average 20). Check the pass checkout: https://2anki.net/ops/business#revenue',
    ],
    [
      'sales by the same day last month',
      {
        sales: {
          available: true,
          value: {
            daysIntoMonth: 14,
            currencies: [
              {
                currency: 'usd',
                thisMonthCents: 70_000,
                lastMonthToDateCents: 100_000,
              },
            ],
          },
        },
        paidNoDeck: {
          available: true,
          value: { triedAndFailed: steady(1, 1), neverTried: steady(20, 4) },
        },
      },
      'Sales this month are more than a quarter behind last month by the same day. Read the revenue breakdown: https://2anki.net/ops/business#revenue',
    ],
    [
      'paid users who never tried',
      {
        paidNoDeck: {
          available: true,
          value: { triedAndFailed: steady(1, 1), neverTried: steady(20, 4) },
        },
      },
      'Paid users who never tried a conversion: 20 (average 4). Check what a new paid user sees first: https://2anki.net/ops/business#paid-value',
    ],
  ];

  it.each(offs)(
    'picks %s when it is the first rule that is a quarter off',
    (_label, overrides, expected) => {
      expect(nextStepFor(figures(overrides))).toBe(expected);
    }
  );

  it('leaves the sales comparison out of the rule in the first week of a month', () => {
    expect(
      nextStepFor(
        figures({
          sales: {
            available: true,
            value: {
              daysIntoMonth: 1,
              currencies: [
                {
                  currency: 'usd',
                  thisMonthCents: 1_000,
                  lastMonthToDateCents: 9_000,
                },
              ],
            },
          },
        })
      )
    ).toBe(
      'Nothing is more than a quarter off its average. No ops action this week.'
    );
  });

  it('reports an unavailable source before any number that is off', () => {
    expect(
      nextStepFor(
        figures({
          passSales: {
            available: false,
            source: 'pass sales',
            reason: 'connection refused',
          },
          paidNoDeck: {
            available: true,
            value: { triedAndFailed: steady(9, 3), neverTried: steady(5, 5) },
          },
        })
      )
    ).toBe(
      'Find out why pass sales was unavailable (connection refused). The numbers below are incomplete until it is back.'
    );
  });
});
