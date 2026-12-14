import knex from 'knex';
import { DayPassCreditRepository } from './DayPassCreditRepository';

const pg = knex({ client: 'pg' });

describe('DayPassCreditRepository generated SQL', () => {
  const repo = new DayPassCreditRepository(pg);

  it('marks a credit redeemed by its paid session, once', () => {
    const sql = repo
      .buildMarkRedeemedQuery('cs_paid', new Date('2026-11-12T00:00:00.000Z'))
      .toString();
    expect(sql).toContain('update "day_pass_credits"');
    expect(sql).toContain('"redeemed_at" =');
    expect(sql).toContain('"checkout_session_id" = \'cs_paid\'');
    expect(sql).toContain('"redeemed_at" is null');
  });
});
