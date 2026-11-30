import knex, { type Knex } from 'knex';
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

  it('pools every grant source, and sums only purchases for bought credits', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const now = new Date('2026-05-12T00:00:00.000Z');
    const sum = repo.buildSumActiveCreditsQuery(42, now).toString();
    const purchased = repo
      .buildSumActivePurchasedCreditsQuery(42, now)
      .toString();
    expect(sum).not.toContain('"source"');
    expect(purchased).toContain(`"source" in ('pack', 'apple')`);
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

  it('reads each unexpired grant less what usage events charged to it', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const now = new Date('2026-05-12T00:00:00.000Z');
    const { sql, bindings } = repo
      .buildActiveGrantsLeftQuery(42, now, null)
      .toSQL();
    expect(sql).toBe(
      `select "g"."id", "g"."expires_at", "g"."created_at", g.amount_credits - coalesce((select sum((e.props->'bought_credit_grants'->>(g.id::text))::numeric) from events e where e.name = ? and e.user_id = g.user_id and e.props->'bought_credit_grants'->>(g.id::text) is not null), 0) as credits_left from "ai_credit_grants" as "g" where "g"."user_id" = ? and "g"."expires_at" > ? order by "g"."expires_at" asc, "g"."id" asc`
    );
    expect(bindings).toEqual(['ai_usage_recorded', 42, now]);
  });

  it('reads only purchased grants for the bought balance', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildActiveGrantsLeftQuery(42, new Date('2026-05-12T00:00:00.000Z'), [
        'pack',
        'apple',
      ])
      .toString();
    expect(sql).toContain(`"g"."source" in ('pack', 'apple')`);
  });

  it('inserts a pack grant that ignores a duplicate stripe session id', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildInsertPackGrantQuery({
        userId: 42,
        amountCredits: 250,
        expiresAt: new Date('2026-08-10T00:00:00.000Z'),
        stripeSessionId: 'cs_test_123',
        paymentIntentId: null,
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

  it('stores the payment intent and lands a pack already refunded as ended', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildInsertPackGrantQuery({
        userId: 42,
        amountCredits: 250,
        expiresAt: new Date('2026-08-10T00:00:00.000Z'),
        stripeSessionId: 'cs_test_123',
        paymentIntentId: 'pi_test_123',
      })
      .toString();
    expect(sql).toContain('"payment_intent_id"');
    expect(sql).toContain(
      `case when exists (select 1 from "refunded_payment_intents" where "payment_intent_id" = 'pi_test_123') then least(`
    );
    expect(sql).toContain('on conflict ("stripe_session_id") do nothing');
  });

  it('finds a pack, never an Apple grant, by its payment intent', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildFindPackGrantByPaymentIntentQuery('pi_test_123')
      .toString();
    expect(sql).toBe(
      `select "id", "user_id", "amount_credits", "expires_at", "refunded_cents", "reversed_at" from "ai_credit_grants" where "source" = 'pack' and "payment_intent_id" = 'pi_test_123' order by "id" asc limit 1`
    );
  });

  it('applies a refund only while the pack carries the state that was read', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo
      .buildApplyPackRefundQuery({
        grantId: 9,
        fromRefundedCents: 100,
        toRefundedCents: 300,
        amountCredits: 150,
        reversedAt: null,
      })
      .toString();
    expect(sql).toBe(
      `update "ai_credit_grants" set "amount_credits" = 150, "refunded_cents" = 300, "reversed_at" = NULL where "id" = 9 and "source" = 'pack' and "refunded_cents" = 100 and "reversed_at" is null`
    );
  });

  it('finds a running pack that stores no payment intent on one account', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const { sql, bindings } = repo
      .buildUnlinkedActivePackQuery(42, new Date('2026-06-10T00:00:00.000Z'))
      .toSQL();
    expect(sql).toBe(
      'select "id" from "ai_credit_grants" where "user_id" = ? and "source" = ? and "payment_intent_id" is null and "expires_at" > ? limit ?'
    );
    expect(bindings).toEqual([
      42,
      'pack',
      new Date('2026-06-10T00:00:00.000Z'),
      1,
    ]);
  });

  it('reads a pack, never an Apple grant, by its id', () => {
    const repo = new AiCreditGrantsRepository(pg);
    const sql = repo.buildFindPackGrantByIdQuery(9).toString();
    expect(sql).toBe(
      `select "id", "user_id", "amount_credits", "expires_at", "refunded_cents", "reversed_at" from "ai_credit_grants" where "source" = 'pack' and "id" = 9 limit 1`
    );
  });
});

describe('AiCreditGrantsRepository grants by source', () => {
  let db: Knex;
  const now = new Date('2026-11-29T12:00:00.000Z');
  const later = new Date('2027-02-27T12:00:00.000Z');

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('ai_credit_grants', (t) => {
      t.increments('id');
      t.integer('user_id');
      t.string('source', 16);
      t.integer('amount_credits');
      t.timestamp('expires_at');
      t.string('stripe_session_id').unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.text('payment_intent_id').nullable();
      t.integer('refunded_cents').notNullable().defaultTo(0);
      t.timestamp('reversed_at').nullable();
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('counts a pack bought on the web and one bought in the app as purchases', async () => {
    const repo = new AiCreditGrantsRepository(db);
    await repo.insertPackGrant({
      userId: 7,
      amountCredits: 250,
      expiresAt: later,
      stripeSessionId: 'cs_pack',
      paymentIntentId: null,
    });
    await repo.insertAppleGrant({
      userId: 7,
      amountCredits: 250,
      expiresAt: later,
      appleTransactionId: 'txn-1',
    });

    expect(await repo.sumActivePurchasedCredits(7, now)).toBe(500);
    expect(await repo.sumActiveCredits(7, now)).toBe(500);
  });

  it('leaves a grant from any other source out of purchases, while the pool still counts it', async () => {
    const repo = new AiCreditGrantsRepository(db);
    await db('ai_credit_grants').insert({
      user_id: 7,
      source: 'comp',
      amount_credits: 250,
      expires_at: later,
      stripe_session_id: 'comp-1',
    });

    expect(await repo.sumActivePurchasedCredits(7, now)).toBe(0);
    expect(await repo.sumActiveCredits(7, now)).toBe(250);
  });
});

describe('AiCreditGrantsRepository pack refunds', () => {
  let db: Knex;
  const now = new Date('2026-11-29T12:00:00.000Z');
  const later = new Date('2027-02-27T12:00:00.000Z');

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('ai_credit_grants', (t) => {
      t.increments('id');
      t.integer('user_id');
      t.string('source', 16);
      t.integer('amount_credits');
      t.timestamp('expires_at');
      t.string('stripe_session_id').unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.text('payment_intent_id').nullable();
      t.integer('refunded_cents').notNullable().defaultTo(0);
      t.timestamp('reversed_at').nullable();
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('links a pack found by its session to its payment intent once', async () => {
    const repo = new AiCreditGrantsRepository(db);
    await repo.insertPackGrant({
      userId: 7,
      amountCredits: 250,
      expiresAt: later,
      stripeSessionId: 'cs_old',
      paymentIntentId: null,
    });

    const bySession = await repo.findPackGrantBySessionId('cs_old');
    await repo.linkPaymentIntent(bySession?.id ?? 0, 'pi_old');
    await repo.linkPaymentIntent(bySession?.id ?? 0, 'pi_other');

    expect(await repo.findPackGrantByPaymentIntent('pi_old')).toMatchObject({
      userId: 7,
      amountCredits: 250,
      refundedCents: 0,
      reversed: false,
    });
    expect(await repo.findPackGrantByPaymentIntent('pi_other')).toBeNull();
  });

  it('applies a refund once, however often the same state is written', async () => {
    const repo = new AiCreditGrantsRepository(db);
    await repo.insertPackGrant({
      userId: 7,
      amountCredits: 250,
      expiresAt: later,
      stripeSessionId: 'cs_pack',
      paymentIntentId: null,
    });
    const grant = await repo.findPackGrantBySessionId('cs_pack');
    const update = {
      grantId: grant?.id ?? 0,
      fromRefundedCents: 0,
      toRefundedCents: 500,
      amountCredits: 0,
      reversedAt: now,
    };

    expect(await repo.applyPackRefund(update)).toBe(true);
    expect(await repo.applyPackRefund(update)).toBe(false);
    expect(await repo.findPackGrantBySessionId('cs_pack')).toMatchObject({
      amountCredits: 0,
      refundedCents: 500,
      reversed: true,
    });
    expect(await repo.sumActivePurchasedCredits(7, now)).toBe(0);
  });
});
