import knex, { Knex } from 'knex';

import { GetPlanUnlockUseCase } from './GetPlanUnlockUseCase';
import { isLockedOutOfPlan } from '../../lib/subscriptions/payerAddressProof';
import UsersRepository from '../../data_layer/UsersRepository';

const ADDRESS = 'payer@example.com';
const SUBSCRIBED = '2026-02-01T00:00:00.000Z';
const SIGNED_UP_AFTER = '2026-03-01T00:00:00.000Z';
const PASS_ENDS = '2099-01-01T00:00:00.000Z';

type OtherAccess = 'lifetime' | 'comp grant' | 'live pass';

describe('GetPlanUnlockUseCase for an account that has access some other way', () => {
  let database: Knex;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('subscriptions', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.text('linked_email').nullable();
      t.boolean('active').notNullable().defaultTo(false);
      t.text('payload').nullable();
      t.text('created_at').nullable();
    });
    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.boolean('email_verified').notNullable().defaultTo(false);
      t.boolean('patreon').notNullable().defaultTo(false);
      t.boolean('ankify_access').notNullable().defaultTo(false);
      t.text('created_at').nullable();
      t.text('stripe_customer_id').nullable();
    });
    await database.schema.createTable('user_passes', (t) => {
      t.increments('id').primary();
      t.integer('user_id');
      t.text('kind');
      t.text('expires_at');
    });
    await database('subscriptions').insert({
      email: ADDRESS,
      active: true,
      created_at: SUBSCRIBED,
      payload: JSON.stringify({ id: 'sub_1', status: 'active', metadata: {} }),
    });
  });

  afterEach(async () => {
    await database.destroy();
  });

  const addAccount = async (access: OtherAccess, verified: boolean) => {
    const [id] = await database('users').insert({
      email: ADDRESS,
      email_verified: verified,
      patreon: access === 'lifetime',
      ankify_access: access === 'comp grant',
      created_at: SIGNED_UP_AFTER,
    });
    if (access === 'live pass') {
      await database('user_passes').insert({
        user_id: id,
        kind: '120d',
        expires_at: PASS_ENDS,
      });
    }
    return id;
  };

  const useCase = () =>
    new GetPlanUnlockUseCase(
      new UsersRepository(database),
      (email) => isLockedOutOfPlan(database, email),
      () => ['email']
    );

  it.each<OtherAccess>(['lifetime', 'comp grant', 'live pass'])(
    'still prompts an unconfirmed account with a %s, which stays locked out of the Stripe plan on its address',
    async (access) => {
      const owner = await addAccount(access, false);

      await expect(useCase().execute(owner)).resolves.toEqual({
        locked: true,
        email: ADDRESS,
        methods: ['email'],
      });
    }
  );

  it.each<OtherAccess>(['lifetime', 'comp grant', 'live pass'])(
    'does not prompt a confirmed account with a %s',
    async (access) => {
      const owner = await addAccount(access, true);

      await expect(useCase().execute(owner)).resolves.toEqual({
        locked: false,
      });
    }
  );
});
