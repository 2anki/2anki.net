import { vi } from 'vitest';
vi.mock('../../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
}));

import { InMemorySubscriptionsSourceRepository } from '../../data_layer/SubscriptionsSourceRepository';
import { BusinessMetricsService } from './BusinessMetricsService';
import { WeeklyOpsFiguresService } from './WeeklyOpsFiguresService';

const NOW = new Date('2026-12-09T12:00:00.000Z');
const WEEK_START = new Date('2026-11-30T00:00:00.000Z');

const epoch = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

const subscription = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  status: 'active',
  created: epoch('2026-06-01T00:00:00.000Z'),
  canceled_at: null,
  ended_at: null,
  pause_collection: null,
  cancellation_details: null,
  items: {
    data: [
      {
        price: { unit_amount: 799, recurring: { interval: 'month' } },
        quantity: 1,
      },
    ],
  },
  ...overrides,
});

const emptyList = async () => ({ data: [], has_more: false });

describe('WeeklyOpsFiguresService with the real business metrics', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW.getTime() });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports an ended subscription as churn and a running cancel apart, in the week each happened', async () => {
    const business = new BusinessMetricsService({
      stripeFactory: () =>
        ({
          invoices: { list: emptyList },
          charges: { list: emptyList },
          checkout: { sessions: { list: emptyList } },
        }) as never,
      subscriptionsRepository: new InMemorySubscriptionsSourceRepository([
        subscription('steady'),
        subscription('ended', {
          status: 'canceled',
          canceled_at: epoch('2026-11-02T10:00:00.000Z'),
          ended_at: epoch('2026-12-02T10:00:00.000Z'),
        }),
        subscription('running_cancel', {
          canceled_at: epoch('2026-12-03T10:00:00.000Z'),
        }),
      ]),
    });
    const figures = await new WeeklyOpsFiguresService({
      businessMetrics: () => business.getMetrics(),
      passSalesBetween: async () => ({
        day_passes: 0,
        week_passes: 0,
        semester_passes: 0,
      }),
      paidValue: async () => {
        throw new Error('not under test');
      },
    }).collect(WEEK_START);

    expect(figures.subscriptions).toEqual({
      available: true,
      value: {
        newPaying: { lastWeek: 0, average: 0 },
        ended: { lastWeek: 1, average: 0 },
        stillRunningCancels: 1,
      },
    });
  });
});
