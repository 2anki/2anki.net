import knex, { type Knex } from 'knex';
import LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import RefundedPaymentIntentsRepository from '../../data_layer/RefundedPaymentIntentsRepository';
import { GrantLifetimeForCheckoutUseCase } from './GrantLifetimeForCheckoutUseCase';

const EMAIL = 'buyer@example.invalid';

describe('GrantLifetimeForCheckoutUseCase', () => {
  let db: Knex;
  let useCase: GrantLifetimeForCheckoutUseCase;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.integer('id').primary();
      t.string('email');
      t.boolean('patreon').defaultTo(false);
    });
    await db.schema.createTable('refunded_payment_intents', (t) => {
      t.string('payment_intent_id').primary();
      t.timestamp('refunded_at');
    });
    await db.schema.createTable('lifetime_grants', (t) => {
      t.increments('id');
      t.integer('user_id');
      t.string('payment_intent_id');
      t.boolean('held_before');
      t.timestamp('granted_at').defaultTo(db.fn.now());
      t.timestamp('reversed_at');
      t.unique(['payment_intent_id', 'user_id']);
    });
    await db('users').insert({ id: 1, email: EMAIL });
    useCase = new GrantLifetimeForCheckoutUseCase(
      new LifetimeGrantsRepository(db),
      new RefundedPaymentIntentsRepository(db)
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  const recordedSources = async () =>
    (await db('lifetime_grants').select('payment_intent_id')).map(
      (row: { payment_intent_id: string }) => row.payment_intent_id
    );

  it('records the grant under the payment intent', async () => {
    const outcome = await useCase.execute({
      email: EMAIL,
      paymentIntentId: 'pi_lifetime',
      checkoutSessionId: 'cs_lifetime',
    });

    expect(outcome).toEqual({ status: 'granted', rowsAffected: 1 });
    expect(await recordedSources()).toEqual(['pi_lifetime']);
  });

  it('records a checkout that took no payment intent under its session id', async () => {
    const outcome = await useCase.execute({
      email: EMAIL,
      paymentIntentId: null,
      checkoutSessionId: 'cs_no_intent',
    });

    expect(outcome).toEqual({ status: 'granted', rowsAffected: 1 });
    expect(await recordedSources()).toEqual(['checkout_session:cs_no_intent']);
  });

  it('grants nothing for a payment already reversed', async () => {
    await new RefundedPaymentIntentsRepository(db).markRefunded(
      'pi_lifetime',
      new Date()
    );

    const outcome = await useCase.execute({
      email: EMAIL,
      paymentIntentId: 'pi_lifetime',
      checkoutSessionId: 'cs_lifetime',
    });

    expect(outcome).toEqual({ status: 'already_reversed' });
    expect(await recordedSources()).toEqual([]);
  });
});
