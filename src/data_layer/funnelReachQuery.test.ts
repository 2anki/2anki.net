import knex from 'knex';

import {
  buildFunnelReachByOriginQuery,
  buildFunnelReachQuery,
  mapFunnelReachByOriginRows,
  mapFunnelReachRow,
} from './funnelReachQuery';

const since = new Date('2026-05-29T00:00:00.000Z');
const step = { from: 'upload_started', to: 'deck_downloaded' };

const REACHED_SQL =
  'count(distinct case when user_id in (select user_id from events where name = ? and created_at >= ? and user_id is not null) ' +
  'or anonymous_id in (select anonymous_id from events where name = ? and created_at >= ? and anonymous_id is not null) ' +
  'then COALESCE(user_id::text, anonymous_id) end) as reached';

describe('funnel reach generated SQL', () => {
  const pg = knex({ client: 'pg' });

  afterAll(async () => {
    await pg.destroy();
  });

  it('counts earlier-stage identities and the subset with a later-stage event matched by user or anonymous id', () => {
    const { sql, bindings } = buildFunnelReachQuery(pg, step, since).toSQL();

    expect(sql).toBe(
      'select count(distinct COALESCE(user_id::text, anonymous_id)) as from_identities, ' +
        REACHED_SQL +
        ' from "events" where "name" = ? and "created_at" >= ?'
    );
    expect(bindings).toEqual([
      'deck_downloaded',
      since,
      'deck_downloaded',
      since,
      'upload_started',
      since,
    ]);
  });

  it('groups the same counts by the earlier-stage event origin', () => {
    const { sql, bindings } = buildFunnelReachByOriginQuery(
      pg,
      step,
      since
    ).toSQL();

    expect(sql).toBe(
      "select props->>'signup_origin' as origin, count(distinct COALESCE(user_id::text, anonymous_id)) as from_identities, " +
        REACHED_SQL +
        ` from "events" where "name" = ? and "created_at" >= ? group by props->>'signup_origin'`
    );
    expect(bindings).toEqual([
      'deck_downloaded',
      since,
      'deck_downloaded',
      since,
      'upload_started',
      since,
    ]);
  });
});

describe('mapFunnelReachRow', () => {
  it('coerces the counts pg returns as strings', () => {
    expect(mapFunnelReachRow({ from_identities: '80', reached: '20' })).toEqual(
      { from_identities: 80, reached: 20 }
    );
  });

  it('reads a missing row as zero', () => {
    expect(mapFunnelReachRow(undefined)).toEqual({
      from_identities: 0,
      reached: 0,
    });
  });
});

describe('mapFunnelReachByOriginRows', () => {
  it('keeps the origin and reads a missing one as null', () => {
    expect(
      mapFunnelReachByOriginRows([
        { origin: '/nclex', from_identities: '10', reached: '4' },
        { origin: null, from_identities: 3, reached: 0 },
      ])
    ).toEqual([
      { origin: '/nclex', from_identities: 10, reached: 4 },
      { origin: null, from_identities: 3, reached: 0 },
    ]);
  });
});
