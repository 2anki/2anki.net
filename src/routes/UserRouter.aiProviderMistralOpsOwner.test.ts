import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';

const SECRET = 'ai-provider-mistral-ops-owner-secret';

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.string('password');
    t.boolean('email_verified').defaultTo(false);
    t.boolean('patreon').defaultTo(false);
    t.string('stripe_customer_id');
    t.string('signup_country');
    t.integer('pdf_prints_this_month').defaultTo(0);
    t.timestamp('prints_month_started_at');
    t.timestamp('created_at');
    t.timestamp('last_login_at');
    t.string('ai_provider').nullable();
    t.json('card_options').nullable();
    t.string('theme').nullable();
    t.string('language').nullable();
    t.timestamp('anki_web_acknowledged_at').nullable();
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
    t.timestamp('created_at');
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  return db;
}

function noFlagIsOn() {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
}

async function addAccount(
  email: string,
  emailVerified = true,
  aiProvider: string | null = null
): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    email_verified: emailVerified,
    password: 'hash',
    created_at: new Date('2026-12-01T00:00:00Z'),
    ai_provider: aiProvider,
  });
  return id;
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

const storedChoice = async (owner: number) =>
  (await holder.db!('users').where({ id: owner }).first('ai_provider'))
    ?.ai_provider ?? null;

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('MISTRAL_API_KEY', 'mistral-ops-owner-test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  noFlagIsOn();
  holder.db = await makeDatabase();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(UserRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const put = (cookie: string, body: unknown) =>
  fetch(`${base}/api/users/ai-provider`, {
    method: 'PUT',
    headers: {
      cookie,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
    },
    body: JSON.stringify(body),
  });

const session = (cookie: string) =>
  fetch(`${base}/api/users/debug/locals`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0' },
  });

describe('PUT /api/users/ai-provider with Mistral while its flag is off', () => {
  it('stores Mistral for the confirmed ops owner', async () => {
    const owner = await addAccount(OPS_OWNER_EMAIL);

    const response = await put(await sessionFor(owner), {
      provider: 'mistral',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      offered: ['anthropic', 'mistral'],
      chosen: 'mistral',
    });
    expect(await storedChoice(owner)).toBe('mistral');
  });

  it.each([
    { who: 'a learner', email: 'learner@example.com', confirmed: true },
    {
      who: 'the ops owner address while it is unconfirmed',
      email: OPS_OWNER_EMAIL,
      confirmed: false,
    },
  ])(
    'refuses Mistral for $who, keeping the old choice',
    async ({ email, confirmed }) => {
      const owner = await addAccount(email, confirmed, 'anthropic');

      const response = await put(await sessionFor(owner), {
        provider: 'mistral',
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: 'ai_provider_not_offered',
      });
      expect(await storedChoice(owner)).toBe('anthropic');
    }
  );
});

describe('aiProviders in the session while the Mistral flag is off', () => {
  it.each([
    {
      who: 'the ops owner',
      email: OPS_OWNER_EMAIL,
      confirmed: true,
      offered: ['anthropic', 'mistral'],
    },
    {
      who: 'the ops owner address while it is unconfirmed',
      email: OPS_OWNER_EMAIL,
      confirmed: false,
      offered: ['anthropic'],
    },
    {
      who: 'a learner',
      email: 'learner@example.com',
      confirmed: true,
      offered: ['anthropic'],
    },
  ])(
    'lists $offered for $who who stored Mistral',
    async ({ email, confirmed, offered }) => {
      const owner = await addAccount(email, confirmed, 'mistral');

      const body = await (await session(await sessionFor(owner))).json();

      expect(body.aiProviders).toEqual({ offered, chosen: 'mistral' });
    }
  );
});
