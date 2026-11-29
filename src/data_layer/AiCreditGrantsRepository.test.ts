import knex from 'knex';
import { AiCreditGrantsRepository } from './AiCreditGrantsRepository';

const pg = knex({ client: 'pg' });

describe('AiCreditGrantsRepository generated SQL', () => {
  it('sums only unexpired grants for the user', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const now = new Date('2026-05-12T00:00:00.000Z');
    const sql = repo.buildSumActiveCreditsQuery(42, now).toString();
    expect(sql).toContain('from "ai_credit_grants"');
    expect(sql).toContain('"user_id" = 42');
    expect(sql).toContain('"expires_at" >');
    expect(sql).toContain('sum("amount_credits")');
    expect(sql).toContain('"credits"');
  });

  it('sums packs bought on the web and in the app alike, with no source filter', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const now = new Date('2026-05-12T00:00:00.000Z');
    const sum = repo.buildSumActiveCreditsQuery(42, now).toString();
    const window = repo.buildActiveGrantWindowQuery(42, now).toString();
    expect(sum).not.toContain('"source"');
    expect(window).not.toContain('"source"');
  });

  it('spans the earliest anchor to the latest expiry of unexpired grants', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const now = new Date('2026-05-12T00:00:00.000Z');
    const sql = repo.buildActiveGrantWindowQuery(42, now).toString();
    expect(sql).toContain('from "ai_credit_grants"');
    expect(sql).toContain('"user_id" = 42');
    expect(sql).toContain('"expires_at" >');
    expect(sql).toContain('min("created_at")');
    expect(sql).toContain('"window_start"');
    expect(sql).toContain('max("expires_at")');
    expect(sql).toContain('"window_end"');
  });

  it('inserts a pack grant that ignores a duplicate stripe session id', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildInsertPackGrantQuery({
        userId: 42,
        amountCredits: 250,
        expiresAt: new Date('2026-08-10T00:00:00.000Z'),
        stripeSessionId: 'cs_test_123',
      })
      .toString();
    expect(sql).toContain('insert into "ai_credit_grants"');
    expect(sql).toContain('on conflict ("stripe_session_id") do nothing');
    expect(sql).toContain("'pack'");
    expect(sql).toContain('cs_test_123');
    expect(sql).toContain('returning "id"');
  });

  it('inserts an Apple grant deduped on the prefixed transaction id', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildInsertAppleGrantQuery({
        userId: 42,
        amountCredits: 250,
        expiresAt: new Date('2026-09-01T00:00:00.000Z'),
        appleTransactionId: 'txn-9',
      })
      .toString();
    expect(sql).toContain('insert into "ai_credit_grants"');
    expect(sql).toContain("'apple'");
    expect(sql).toContain("'apple:txn-9'");
    expect(sql).toContain('250');
    expect(sql).toContain('on conflict ("stripe_session_id") do nothing');
  });
});
