import knex from 'knex';

import {
  EmailDeliveryMetricsRepository,
  mapEmailDeliveryRows,
} from './EmailDeliveryMetricsRepository';

const since = new Date('2026-08-08T00:00:00.000Z');

describe('EmailDeliveryMetricsRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new EmailDeliveryMetricsRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('groups our categorised delivery events by category and event type over the window', () => {
    const { sql, bindings } = repository.buildCountsQuery(since).toSQL();

    expect(sql).toBe(
      `select props->>'category' as category, props->>'event_type' as event_type, count(*) as count from "events" where "name" = ? and "created_at" >= ? and props->>'category' is not null group by props->>'category', props->>'event_type' order by props->>'category'`
    );
    expect(bindings).toEqual(['email_delivery_event', since]);
  });
});

describe('row mapping', () => {
  it('coerces counts and defaults a missing event type', () => {
    expect(
      mapEmailDeliveryRows([
        { category: 'magic-link-login', event_type: 'delivered', count: '12' },
        { category: 'magic-link-login', event_type: null, count: 3 },
      ])
    ).toEqual([
      { category: 'magic-link-login', event_type: 'delivered', count: 12 },
      { category: 'magic-link-login', event_type: 'unknown', count: 3 },
    ]);
  });

  it('drops rows with no category, which are mail another product sent through the shared SendGrid account', () => {
    expect(
      mapEmailDeliveryRows([
        { category: null, event_type: 'bounce', count: 40 },
        { category: 'magic-link-login', event_type: 'delivered', count: 5 },
      ])
    ).toEqual([
      { category: 'magic-link-login', event_type: 'delivered', count: 5 },
    ]);
  });
});
