import knexFactory, { type Knex } from 'knex';

import KnexConfig from '../KnexConfig';
import { emailHash } from '../lib/emailHash';
import { InactivityEmailRepository } from './InactivityEmailRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const SAMPLE_HASH = 'hashed-pw';
const LONG_AGO = "now() - interval '1 year'";
const WARNED_AGO = "now() - interval '20 days'";
const LARGE_LIMIT = 1_000_000;

type PaymentSeeder = (
  trx: Knex.Transaction,
  user: { id: number; email: string },
  unique: (label: string) => string
) => Promise<unknown>;

const everPaidCases: Array<[string, PaymentSeeder]> = [
  [
    'a cancelled subscription on their address',
    (trx, user) =>
      trx('subscriptions').insert({
        email: user.email.toUpperCase(),
        active: false,
        payload: JSON.stringify({ status: 'canceled' }),
      }),
  ],
  [
    'a cancelled subscription linked to their address',
    (trx, user, unique) =>
      trx('subscriptions').insert({
        email: `${unique('payer')}@example.invalid`,
        linked_email: user.email,
        active: false,
        payload: JSON.stringify({ status: 'canceled' }),
      }),
  ],
  [
    'a cancelled subscription whose checkout named the account',
    (trx, user, unique) =>
      trx('subscriptions').insert({
        email: `${unique('checkout')}@example.invalid`,
        active: false,
        payload: JSON.stringify({ metadata: { user_id: String(user.id) } }),
      }),
  ],
  [
    'a Stripe customer on the account',
    (trx, user, unique) =>
      trx('users')
        .where({ id: user.id })
        .update({ stripe_customer_id: unique('cus') }),
  ],
  [
    'a lapsed developer tier',
    (trx, user, unique) =>
      trx('subscriptions_developer').insert({
        user_id: user.id,
        active: false,
        stripe_subscription_id: unique('sub'),
        stripe_product_id: unique('prod'),
        payload: JSON.stringify({}),
      }),
  ],
  [
    'a lapsed developer tier on their address',
    (trx, user, unique) =>
      trx('subscriptions_developer').insert({
        email: user.email,
        active: false,
        stripe_subscription_id: unique('sub'),
        stripe_product_id: unique('prod'),
        payload: JSON.stringify({}),
      }),
  ],
  [
    'an expired pass',
    (trx, user, unique) =>
      trx('user_passes').insert({
        user_id: user.id,
        kind: 'day',
        stripe_payment_intent_id: unique('pi'),
        expires_at: trx.raw(LONG_AGO),
      }),
  ],
  [
    'a pass bought signed out and claimed',
    (trx, user, unique) =>
      trx('anonymous_passes').insert({
        claimed_by_user_id: user.id,
        kind: 'day',
        payment_intent_id: unique('pi'),
        stripe_session_id: unique('cs'),
        expires_at: trx.raw(LONG_AGO),
      }),
  ],
  [
    'a pass bought signed out with their address',
    (trx, user, unique) =>
      trx('anonymous_passes').insert({
        buyer_email_hash: emailHash(user.email),
        kind: 'day',
        payment_intent_id: unique('pi'),
        stripe_session_id: unique('cs'),
        expires_at: trx.raw(LONG_AGO),
      }),
  ],
  [
    'a day pass credit',
    (trx, user, unique) =>
      trx('day_pass_credits').insert({
        user_id: user.id,
        day_pass_payment_intent_id: unique('pi'),
      }),
  ],
  [
    'an expired credit pack',
    (trx, user, unique) =>
      trx('ai_credit_grants').insert({
        user_id: user.id,
        amount_credits: 100,
        source: 'pack',
        payment_intent_id: unique('pi'),
        expires_at: trx.raw(LONG_AGO),
      }),
  ],
  [
    'an Apple purchase',
    (trx, user, unique) =>
      trx('apple_transactions').insert({
        user_id: user.id,
        transaction_id: unique('tx'),
        product_id: unique('product'),
        environment: 'Sandbox',
      }),
  ],
];

(RUN_INTEGRATION ? describe : describe.skip)(
  'InactivityEmailRepository against Postgres (integration)',
  () => {
    const db = knexFactory({
      ...KnexConfig,
      connection: { connectionString: process.env.DATABASE_URL },
    });
    let trx: Knex.Transaction;
    let repository: InactivityEmailRepository;
    let sequence = 0;

    const unique = (label: string) =>
      `inactivity-${label}-${process.pid}-${Date.now()}-${sequence++}`;

    async function seedInactiveUser(): Promise<{ id: number; email: string }> {
      const email = `${unique('user')}@example.invalid`;
      const [row] = await trx('users')
        .insert({
          name: 'Inactive',
          email,
          password: SAMPLE_HASH,
          created_at: trx.raw(LONG_AGO),
          last_login_at: trx.raw(LONG_AGO),
        })
        .returning('id');
      return { id: row.id, email };
    }

    async function warnAt(userId: number, sentAt: string): Promise<void> {
      await trx('inactivity_emails').insert({
        user_id: userId,
        token: unique('token'),
        sent_at: trx.raw(sentAt),
      });
    }

    const warn = (userId: number) => warnAt(userId, WARNED_AGO);

    async function hardBounce(email: string): Promise<void> {
      await trx('suppression_events').insert({
        email_hash: emailHash(email),
        event_type: 'bounce',
        sg_event_id: unique('sg'),
        event_at: trx.raw("now() - interval '1 day'"),
      });
    }

    const includes = (rows: Array<{ id: number }>, userId: number) =>
      rows.some((row) => row.id === userId);

    const isWarned = async (userId: number) =>
      includes(await repository.getUsersToNotify(LARGE_LIMIT), userId);
    const isDeletedAfterWarning = async (userId: number) =>
      includes(await repository.getUsersToDelete(LARGE_LIMIT), userId);
    const isDeletedAsDeadAddress = async (userId: number) =>
      includes(await repository.getDeadAddressCandidates(LARGE_LIMIT), userId);

    beforeEach(async () => {
      trx = await db.transaction();
      repository = new InactivityEmailRepository(trx);
    });

    afterEach(async () => {
      await trx.rollback();
    });

    afterAll(async () => {
      await db.destroy();
    });

    it('warns and then deletes an inactive account that never paid', async () => {
      const unwarned = await seedInactiveUser();
      const warned = await seedInactiveUser();
      await warn(warned.id);
      const bounced = await seedInactiveUser();
      await hardBounce(bounced.email);

      expect(await isWarned(unwarned.id)).toBe(true);
      expect(await isDeletedAfterWarning(warned.id)).toBe(true);
      expect(await isDeletedAsDeadAddress(bounced.id)).toBe(true);
    });

    it.each(everPaidCases)(
      'never warns or deletes an account with %s',
      async (_label, seedPayment) => {
        const unwarned = await seedInactiveUser();
        await seedPayment(trx, unwarned, unique);
        const warned = await seedInactiveUser();
        await warn(warned.id);
        await seedPayment(trx, warned, unique);
        const bounced = await seedInactiveUser();
        await hardBounce(bounced.email);
        await seedPayment(trx, bounced, unique);

        expect(await isWarned(unwarned.id)).toBe(false);
        expect(await isDeletedAfterWarning(warned.id)).toBe(false);
        expect(await isDeletedAsDeadAddress(bounced.id)).toBe(false);
      }
    );

    it('keeps a warned account until the named day has ended in every timezone', async () => {
      const namedDayStillRunning = await seedInactiveUser();
      await warnAt(
        namedDayStillRunning.id,
        "now() - interval '15 days 11 hours'"
      );
      const namedDayOverEverywhere = await seedInactiveUser();
      await warnAt(
        namedDayOverEverywhere.id,
        "now() - interval '15 days 13 hours'"
      );

      expect(await isDeletedAfterWarning(namedDayStillRunning.id)).toBe(false);
      expect(await isDeletedAfterWarning(namedDayOverEverywhere.id)).toBe(true);
    });

    it('does not delete a warned account that signed in after the warning', async () => {
      const signedInSince = await seedInactiveUser();
      await warn(signedInSince.id);
      await trx('users')
        .where({ id: signedInSince.id })
        .update({ last_login_at: trx.raw("now() - interval '5 days'") });
      const stillAway = await seedInactiveUser();
      await warn(stillAway.id);

      expect(await isDeletedAfterWarning(signedInSince.id)).toBe(false);
      expect(await isDeletedAfterWarning(stillAway.id)).toBe(true);
    });
  }
);
