import knex, { Knex } from 'knex';
import { vi } from 'vitest';

import {
  GetPlanUnlockUseCase,
  PlanUnlockAccounts,
} from './GetPlanUnlockUseCase';
import { isLockedOutOfPlan } from '../../lib/subscriptions/payerAddressProof';
import AuthenticationService from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';

const ADDRESS = 'payer@example.com';
const OTHER_ADDRESS = 'someone-else@example.com';
const SUBSCRIBED = '2026-02-01T00:00:00.000Z';
const SIGNED_UP_AFTER = '2026-03-01T00:00:00.000Z';
const METHODS = ['email', 'google'] as const;

describe('GetPlanUnlockUseCase', () => {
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
      t.text('created_at').nullable();
      t.text('stripe_customer_id').nullable();
    });
  });

  afterEach(async () => {
    await database.destroy();
  });

  const accounts: PlanUnlockAccounts = {
    getById: async (id) =>
      database('users').where({ id }).select('email', 'email_verified').first(),
  };

  const addPlan = (email: string) =>
    database('subscriptions').insert({
      email,
      active: true,
      created_at: SUBSCRIBED,
      payload: JSON.stringify({ id: 'sub_1', status: 'active', metadata: {} }),
    });

  const addAccount = async (email: string, verified: boolean) => {
    const [id] = await database('users').insert({
      email,
      email_verified: verified,
      created_at: SIGNED_UP_AFTER,
    });
    return id;
  };

  const buildUseCase = (
    isLockedOut: (email: string) => Promise<boolean> = (email) =>
      isLockedOutOfPlan(database, email)
  ) => new GetPlanUnlockUseCase(accounts, isLockedOut, () => [...METHODS]);

  it('offers an unconfirmed account its own address and the configured ways to prove it', async () => {
    await addPlan(ADDRESS);
    const owner = await addAccount(ADDRESS, false);

    await expect(buildUseCase().execute(owner)).resolves.toEqual({
      locked: true,
      email: ADDRESS,
      methods: ['email', 'google'],
    });
  });

  it('answers not locked for an unconfirmed account with no plan on its address', async () => {
    const owner = await addAccount(ADDRESS, false);

    await expect(buildUseCase().execute(owner)).resolves.toEqual({
      locked: false,
    });
  });

  it('answers only for the caller, never for a locked plan on another address', async () => {
    await addPlan(OTHER_ADDRESS);
    await addAccount(OTHER_ADDRESS, false);
    const owner = await addAccount(ADDRESS, false);

    await expect(buildUseCase().execute(owner)).resolves.toEqual({
      locked: false,
    });
  });

  it('answers not locked for an unconfirmed account with a live plan linked to it', async () => {
    await addPlan(ADDRESS);
    await database('subscriptions').insert({
      email: OTHER_ADDRESS,
      linked_email: ADDRESS,
      active: true,
    });
    const owner = await addAccount(ADDRESS, false);

    await expect(buildUseCase().execute(owner)).resolves.toEqual({
      locked: false,
    });
  });

  it('skips the plan lookup for a confirmed account', async () => {
    await addPlan(ADDRESS);
    const owner = await addAccount(ADDRESS, true);
    const isLockedOut = vi.fn(async () => true);

    await expect(buildUseCase(isLockedOut).execute(owner)).resolves.toEqual({
      locked: false,
    });
    expect(isLockedOut).not.toHaveBeenCalled();
  });

  it('answers not locked for an owner with no account row', async () => {
    await expect(buildUseCase().execute(404)).resolves.toEqual({
      locked: false,
    });
  });

  it('leaves the plan in force once the address is confirmed, with no other step', async () => {
    await addPlan(ADDRESS);
    const owner = await addAccount(ADDRESS, false);
    const authService = new AuthenticationService(
      new TokenRepository(database),
      new UsersRepository(database)
    );
    await expect(authService.getIsSubscriber(database, ADDRESS)).resolves.toBe(
      false
    );

    await database('users')
      .where({ id: owner })
      .update({ email_verified: true });

    await expect(buildUseCase().execute(owner)).resolves.toEqual({
      locked: false,
    });
    await expect(authService.getIsSubscriber(database, ADDRESS)).resolves.toBe(
      true
    );
  });
});
