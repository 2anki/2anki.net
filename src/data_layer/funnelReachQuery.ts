import type { Knex } from 'knex';

export interface FunnelStep {
  from: string;
  to: string;
}

export const UPLOAD_TO_DOWNLOAD: FunnelStep = {
  from: 'upload_started',
  to: 'deck_downloaded',
};

export const DOWNLOAD_TO_SIGNUP: FunnelStep = {
  from: 'deck_downloaded',
  to: 'account_created',
};

export const DOWNLOAD_TO_PAID: FunnelStep = {
  from: 'deck_downloaded',
  to: 'checkout_completed',
};

export interface FunnelReachCounts {
  from_identities: number;
  reached: number;
}

export interface FunnelReachByOriginCounts extends FunnelReachCounts {
  origin: string | null;
}

export interface FunnelReachRow {
  from_identities: number | string | null;
  reached: number | string | null;
}

const IDENTITY_SQL = 'COALESCE(user_id::text, anonymous_id)';

const FROM_IDENTITIES_SQL = `count(distinct ${IDENTITY_SQL}) as from_identities`;

const REACHED_SQL =
  'count(distinct case when user_id in (select user_id from events where name = ? and created_at >= ? and user_id is not null) ' +
  'or anonymous_id in (select anonymous_id from events where name = ? and created_at >= ? and anonymous_id is not null) ' +
  `then ${IDENTITY_SQL} end) as reached`;

function reachedColumn(database: Knex, step: FunnelStep, since: Date) {
  return database.raw(REACHED_SQL, [step.to, since, step.to, since]);
}

export function buildFunnelReachQuery(
  database: Knex,
  step: FunnelStep,
  since: Date
): Knex.QueryBuilder {
  return database('events')
    .select(
      database.raw(FROM_IDENTITIES_SQL),
      reachedColumn(database, step, since)
    )
    .where('name', step.from)
    .where('created_at', '>=', since);
}

export function buildFunnelReachByOriginQuery(
  database: Knex,
  step: FunnelStep,
  since: Date
): Knex.QueryBuilder {
  return database('events')
    .select(
      database.raw("props->>'signup_origin' as origin"),
      database.raw(FROM_IDENTITIES_SQL),
      reachedColumn(database, step, since)
    )
    .where('name', step.from)
    .where('created_at', '>=', since)
    .groupByRaw("props->>'signup_origin'");
}

export function mapFunnelReachRow(
  row: FunnelReachRow | undefined
): FunnelReachCounts {
  return {
    from_identities: Number(row?.from_identities ?? 0),
    reached: Number(row?.reached ?? 0),
  };
}

export function mapFunnelReachByOriginRows(
  rows: Array<FunnelReachRow & { origin?: string | null }>
): FunnelReachByOriginCounts[] {
  return rows.map((row) => ({
    origin: row.origin ?? null,
    ...mapFunnelReachRow(row),
  }));
}
