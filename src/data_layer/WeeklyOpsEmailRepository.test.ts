import { vi } from 'vitest';
import knex, { type Knex } from 'knex';

import { JOB_LOCK_KEYS } from './JobLockRepository';
import {
  CLAIM_WEEK_SQL,
  claimWeekBindings,
  WeeklyOpsEmailRepository,
} from './WeeklyOpsEmailRepository';

const NOW = new Date('2026-12-07T06:00:00.000Z');

function makeDatabase(claimRows: Array<{ id: number }>) {
  const rawCalls: Array<{ sql: string; bindings: unknown[] }> = [];
  const trx = {
    raw: vi.fn(async (sql: string, bindings: unknown[]) => {
      rawCalls.push({ sql, bindings });
      return { rows: sql === CLAIM_WEEK_SQL ? claimRows : [] };
    }),
  };
  const database = {
    transaction: vi.fn(async (cb: (t: typeof trx) => Promise<unknown>) =>
      cb(trx)
    ),
  } as unknown as Knex;
  return { database, rawCalls };
}

describe('WeeklyOpsEmailRepository', () => {
  it('takes the weekly ops lock before inserting the claim for the week', async () => {
    const { database, rawCalls } = makeDatabase([{ id: 42 }]);

    const claimId = await new WeeklyOpsEmailRepository(database).claim(
      '2026-11-30',
      NOW
    );

    expect(claimId).toBe('42');
    expect(rawCalls).toEqual([
      {
        sql: 'select pg_advisory_xact_lock(?)',
        bindings: [JOB_LOCK_KEYS.weeklyOpsEmail],
      },
      { sql: CLAIM_WEEK_SQL, bindings: claimWeekBindings('2026-11-30', NOW) },
    ]);
  });

  it('returns null when the week already has a claim row', async () => {
    const { database } = makeDatabase([]);

    await expect(
      new WeeklyOpsEmailRepository(database).claim('2026-11-30', NOW)
    ).resolves.toBeNull();
  });

  it('inserts only when no server-marked row for the week exists', () => {
    const sql = knex({ client: 'pg' })
      .raw(CLAIM_WEEK_SQL, claimWeekBindings('2026-11-30', NOW))
      .toString();

    expect(sql).toContain(
      `insert into events (name, props, created_at) select 'weekly_ops_email_sent', '{"week":"2026-11-30","server_marker":true}'::jsonb,`
    );
    expect(sql).toContain(
      `where not exists ( select 1 from events where name = 'weekly_ops_email_sent' and user_id is null and anonymous_id is null and props @> '{"week":"2026-11-30","server_marker":true}'::jsonb ) returning id`
    );
  });
});
