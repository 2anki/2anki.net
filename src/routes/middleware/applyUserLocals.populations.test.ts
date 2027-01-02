import knex, { Knex } from 'knex';
import type { Request, Response } from 'express';

import { applyUserLocals, configureUserLocal } from './configureUserLocal';
import AuthenticationService, {
  UserWithOwner,
} from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import {
  InMemoryUserPassRepository,
  PassKind,
} from '../../data_layer/UserPassRepository';
import { InMemoryAnonymousPassRepository } from '../../data_layer/AnonymousPassRepository';

const NOW = new Date('2026-06-01T00:00:00.000Z');
const ME = 'me@example.com';
const PAYER = 'payer@example.com';
const PLAN_STARTED = '2026-02-01T00:00:00.000Z';
const BEFORE_PLAN = '2026-01-01T00:00:00.000Z';
const AFTER_PLAN = '2026-03-01T00:00:00.000Z';
const IN_A_WEEK = new Date('2026-06-08T00:00:00.000Z');
const IN_THREE_DAYS = new Date('2026-06-04T00:00:00.000Z');

interface SubscriptionSeed {
  email: string;
  linked_email?: string | null;
  active: boolean;
  payload?: object;
  stripe_product_id?: string | null;
}

interface Population {
  name: string;
  accountEmail?: string;
  verified?: boolean;
  createdAt?: string;
  patreon?: boolean;
  ankifyAccess?: boolean;
  subscriptions?: SubscriptionSeed[];
  pass?: { kind: PassKind; expires_at: Date; stripe_payment_intent_id: string };
  isSubscriber: boolean;
  subscriptionInfo: {
    active: boolean;
    email: string | null | undefined;
    linked_email: string | null | undefined;
  };
  locals: Record<string, unknown>;
}

const NO_INFO = { active: false, email: undefined, linked_email: undefined };

const freeLocals = (overrides: Record<string, unknown> = {}) => ({
  subscriber: false,
  passExpiresAt: null,
  passKind: null,
  semesterRenewalOpen: false,
  semesterRenewalNeedsConfirmedEmail: false,
  planSource: null,
  ...overrides,
});

const subscriberLocals = { subscriber: true, planSource: 'stripe' };

const POPULATIONS: Population[] = [
  {
    name: 'free account with no plan rows',
    verified: true,
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'monthly subscriber paying from a verified address',
    verified: true,
    subscriptions: [{ email: ME, active: true }],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'Auto Sync subscriber paying from a verified address',
    verified: true,
    subscriptions: [
      { email: ME, active: true, stripe_product_id: 'prod_auto_sync' },
    ],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'lifetime (patreon) holder with no plan rows',
    verified: true,
    patreon: true,
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({ planSource: 'lifetime' }),
  },
  {
    name: 'ankify_access comp with no plan rows',
    verified: true,
    ankifyAccess: true,
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'pass holder with no plan rows',
    verified: true,
    pass: {
      kind: '7d',
      expires_at: IN_A_WEEK,
      stripe_payment_intent_id: 'pi_1',
    },
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({
      subscriber: true,
      passKind: '7d',
      passExpiresAt: IN_A_WEEK.toISOString(),
    }),
  },
  {
    name: 'Apple plan holder',
    verified: true,
    pass: {
      kind: 'unlimited',
      expires_at: IN_A_WEEK,
      stripe_payment_intent_id: 'apple:txn_1',
    },
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({
      subscriber: true,
      passKind: 'unlimited',
      passExpiresAt: IN_A_WEEK.toISOString(),
      planSource: 'apple',
    }),
  },
  {
    name: 'unverified payer whose account predates the plan (proven)',
    verified: false,
    createdAt: BEFORE_PLAN,
    subscriptions: [{ email: ME, active: true }],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'unverified payer whose checkout named the account (proven)',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [
      { email: ME, active: true, payload: { metadata: { user_id: '7' } } },
    ],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'unverified payer who signed up after the plan (unproven)',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [{ email: ME, active: true }],
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'unverified payer on a plan linked to someone else (unproven)',
    verified: false,
    createdAt: BEFORE_PLAN,
    subscriptions: [
      { email: ME, linked_email: 'owner@example.com', active: true },
    ],
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'unverified payer on a plan another checkout named (unproven)',
    verified: false,
    createdAt: BEFORE_PLAN,
    subscriptions: [
      { email: ME, active: true, payload: { metadata: { user_id: '99' } } },
    ],
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'unproven payer who also holds a pass',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [{ email: ME, active: true }],
    pass: {
      kind: '7d',
      expires_at: IN_A_WEEK,
      stripe_payment_intent_id: 'pi_2',
    },
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({
      subscriber: true,
      passKind: '7d',
      passExpiresAt: IN_A_WEEK.toISOString(),
    }),
  },
  {
    name: 'semester pass in its renewal window on an unproven plan',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [{ email: ME, active: true }],
    pass: {
      kind: '120d',
      expires_at: IN_THREE_DAYS,
      stripe_payment_intent_id: 'pi_3',
    },
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({
      subscriber: true,
      passKind: '120d',
      passExpiresAt: IN_THREE_DAYS.toISOString(),
      semesterRenewalOpen: true,
      semesterRenewalNeedsConfirmedEmail: true,
    }),
  },
  {
    name: 'semester pass in its renewal window with no plan rows',
    verified: true,
    pass: {
      kind: '120d',
      expires_at: IN_THREE_DAYS,
      stripe_payment_intent_id: 'pi_4',
    },
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals({
      subscriber: true,
      passKind: '120d',
      passExpiresAt: IN_THREE_DAYS.toISOString(),
      semesterRenewalOpen: true,
    }),
  },
  {
    name: 'recipient of an active plan linked by another payer',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [{ email: PAYER, linked_email: ME, active: true }],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: PAYER, linked_email: ME },
    locals: subscriberLocals,
  },
  {
    name: 'recipient of a lapsed linked plan',
    verified: true,
    subscriptions: [{ email: PAYER, linked_email: ME, active: false }],
    isSubscriber: false,
    subscriptionInfo: { active: false, email: PAYER, linked_email: ME },
    locals: freeLocals(),
  },
  {
    name: 'lapsed linked plan plus an own active plan',
    verified: true,
    subscriptions: [
      { email: PAYER, linked_email: ME, active: false },
      { email: ME, active: true },
    ],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'lapsed linked plan plus an own unproven active plan',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [
      { email: PAYER, linked_email: ME, active: false },
      { email: ME, active: true },
    ],
    isSubscriber: false,
    subscriptionInfo: { active: false, email: PAYER, linked_email: ME },
    locals: freeLocals(),
  },
  {
    name: 'active linked plan plus an own unproven plan',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [
      { email: PAYER, linked_email: ME, active: true },
      { email: ME, active: true },
    ],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: PAYER, linked_email: ME },
    locals: subscriberLocals,
  },
  {
    name: 'two linked plans, one lapsed and one active',
    verified: true,
    subscriptions: [
      { email: 'old-payer@example.com', linked_email: ME, active: false },
      { email: PAYER, linked_email: ME, active: true },
    ],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: PAYER, linked_email: ME },
    locals: subscriberLocals,
  },
  {
    name: 'lapsed own plan from a verified address',
    verified: true,
    subscriptions: [{ email: ME, active: false }],
    isSubscriber: false,
    subscriptionInfo: { active: false, email: ME, linked_email: null },
    locals: freeLocals(),
  },
  {
    name: 'lapsed own plan from an unproven address',
    verified: false,
    createdAt: AFTER_PLAN,
    subscriptions: [{ email: ME, active: false }],
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'plan linked to its own payer address',
    verified: true,
    subscriptions: [{ email: ME, linked_email: ME, active: true }],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: ME },
    locals: subscriberLocals,
  },
  {
    name: 'mixed-case account address paying from a verified address',
    accountEmail: 'Me@Example.com',
    verified: true,
    subscriptions: [{ email: ME, active: true }],
    isSubscriber: true,
    subscriptionInfo: { active: true, email: ME, linked_email: null },
    locals: subscriberLocals,
  },
  {
    name: 'account address with surrounding spaces',
    accountEmail: ` ${ME} `,
    verified: true,
    subscriptions: [{ email: ME, active: true }],
    isSubscriber: false,
    subscriptionInfo: NO_INFO,
    locals: freeLocals(),
  },
  {
    name: 'free account whose address pays for someone else',
    verified: true,
    subscriptions: [
      { email: ME, linked_email: 'friend@example.com', active: true },
    ],
    isSubscriber: true,
    subscriptionInfo: {
      active: true,
      email: ME,
      linked_email: 'friend@example.com',
    },
    locals: subscriberLocals,
  },
];

async function makeDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable();
    t.boolean('email_verified').notNullable().defaultTo(false);
    t.boolean('patreon').notNullable().defaultTo(false);
    t.boolean('ankify_access').notNullable().defaultTo(false);
    t.text('stripe_customer_id').nullable();
    t.text('created_at').nullable();
  });
  await database.schema.createTable('subscriptions', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable().unique();
    t.text('linked_email').nullable();
    t.boolean('active').notNullable().defaultTo(false);
    t.text('payload').nullable();
    t.text('stripe_product_id').nullable();
    t.text('created_at').nullable();
  });
  return database;
}

async function seed(database: Knex, population: Population) {
  const accountEmail = population.accountEmail ?? ME;
  await database('users').insert({
    id: 7,
    email: accountEmail,
    email_verified: population.verified === true,
    patreon: population.patreon === true,
    ankify_access: population.ankifyAccess === true,
    created_at: population.createdAt ?? BEFORE_PLAN,
  });
  for (const row of population.subscriptions ?? []) {
    await database('subscriptions').insert({
      email: row.email,
      linked_email: row.linked_email ?? null,
      active: row.active,
      payload: JSON.stringify({ id: 'sub_1', ...row.payload }),
      stripe_product_id: row.stripe_product_id ?? null,
      created_at: PLAN_STARTED,
    });
  }
  const passes = new InMemoryUserPassRepository();
  if (population.pass != null) {
    passes.seed({ user_id: 7, ...population.pass });
  }
  const user = {
    owner: 7,
    id: 7,
    email: accountEmail,
    patreon: population.patreon === true,
    ankify_access: population.ankifyAccess === true,
  } as unknown as UserWithOwner;
  return { passes, user, accountEmail };
}

describe('applyUserLocals per population, against the real subscriptions reads', () => {
  let database: Knex;
  let authService: AuthenticationService;

  beforeEach(async () => {
    database = await makeDatabase();
    authService = new AuthenticationService(
      new TokenRepository(database),
      new UsersRepository(database)
    );
  });

  afterEach(async () => {
    await database.destroy();
  });

  it.each(POPULATIONS)('$name: res.locals', async (population) => {
    const { passes, user, accountEmail } = await seed(database, population);
    const res = { locals: {} } as Response;

    await applyUserLocals(res, user, authService, database, NOW, passes);

    expect(res.locals).toEqual({
      owner: 7,
      email: accountEmail,
      patreon: population.patreon === true,
      ankify_access: population.ankifyAccess === true,
      chat_consent_at: null,
      ai_provider: null,
      ...population.locals,
      subscriptionInfo: population.subscriptionInfo,
    });
  });

  it.each(POPULATIONS)('$name: getIsSubscriber', async (population) => {
    const { accountEmail } = await seed(database, population);

    await expect(
      authService.getIsSubscriber(database, accountEmail)
    ).resolves.toBe(population.isSubscriber);
  });

  it.each(POPULATIONS)('$name: getSubscriptionInfo', async (population) => {
    const { accountEmail } = await seed(database, population);

    await expect(
      authService.getSubscriptionInfo(database, accountEmail)
    ).resolves.toEqual(population.subscriptionInfo);
  });

  it.each([
    { name: 'free account with no plan rows', queries: 1 },
    { name: 'recipient of an active plan linked by another payer', queries: 1 },
    { name: 'monthly subscriber paying from a verified address', queries: 3 },
    {
      name: 'unverified payer who signed up after the plan (unproven)',
      queries: 3,
    },
  ])(
    '$name: reads plan state in $queries queries',
    async ({ name, queries }) => {
      const population = POPULATIONS.find((entry) => entry.name === name)!;
      const { passes, user } = await seed(database, population);
      const sql: string[] = [];
      database.on('query', (query: { sql: string }) => sql.push(query.sql));

      await applyUserLocals(
        { locals: {} } as Response,
        user,
        authService,
        database,
        NOW,
        passes
      );

      expect(sql).toHaveLength(queries);
    }
  );

  it('signed-out visitor: sets no locals', async () => {
    const res = { locals: {} } as Response;

    await configureUserLocal(
      { headers: {}, cookies: {} } as unknown as Request,
      res,
      authService,
      database,
      new InMemoryAnonymousPassRepository(),
      NOW
    );

    expect(res.locals).toEqual({});
  });
});
