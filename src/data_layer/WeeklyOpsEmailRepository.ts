import type { Knex } from 'knex';

import { withServerMarker } from '../lib/events/serverEventProps';
import type { KnownEvent } from '../types/AnalyticsEvents';
import { JOB_LOCK_KEYS } from './JobLockRepository';

export const WEEKLY_OPS_EMAIL_EVENT: KnownEvent = 'weekly_ops_email_sent';

export const CLAIM_WEEK_SQL = [
  'insert into events (name, props, created_at)',
  'select ?, ?::jsonb, ?',
  'where not exists (',
  'select 1 from events where name = ? and user_id is null',
  'and anonymous_id is null and props @> ?::jsonb',
  ') returning id',
].join(' ');

const LOCK_SQL = 'select pg_advisory_xact_lock(?)';

export interface IWeeklyOpsEmailClaims {
  claim(week: string, now: Date): Promise<string | null>;
  release(claimId: string): Promise<void>;
}

export function claimWeekBindings(week: string, now: Date): Knex.RawBinding[] {
  const props = JSON.stringify(withServerMarker({ week }));
  return [WEEKLY_OPS_EMAIL_EVENT, props, now, WEEKLY_OPS_EMAIL_EVENT, props];
}

export class WeeklyOpsEmailRepository implements IWeeklyOpsEmailClaims {
  constructor(private readonly database: Knex) {}

  claim(week: string, now: Date): Promise<string | null> {
    return this.database.transaction(async (trx) => {
      await trx.raw(LOCK_SQL, [JOB_LOCK_KEYS.weeklyOpsEmail]);
      const result = await trx.raw(
        CLAIM_WEEK_SQL,
        claimWeekBindings(week, now)
      );
      const id = (result as { rows?: Array<{ id: unknown }> }).rows?.[0]?.id;
      return id == null ? null : String(id);
    });
  }

  async release(claimId: string): Promise<void> {
    await this.database('events')
      .where({ id: claimId, name: WEEKLY_OPS_EMAIL_EVENT })
      .del();
  }
}
