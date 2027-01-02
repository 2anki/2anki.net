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
import {
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../test/fakes/builtCardModelProviders';

const SECRET = 'ai-provider-route-secret';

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

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function addAccount(
  aiProvider: string | null = null,
  email = 'learner@example.com'
): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email,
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
  vi.stubEnv('MISTRAL_API_KEY', '');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  flagsOn();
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
  restoreBuiltProviders();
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

const session = (cookie = '') =>
  fetch(`${base}/api/users/debug/locals`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0' },
  });

describe('PUT /api/users/ai-provider', () => {
  it('refuses a signed-out request', async () => {
    const response = await put('', { provider: 'anthropic' });

    expect(response.status).toBe(401);
  });

  it('stores Anthropic, which is always on offer', async () => {
    const owner = await addAccount();

    const response = await put(await sessionFor(owner), {
      provider: 'anthropic',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      offered: ['anthropic'],
      chosen: 'anthropic',
    });
    expect(await storedChoice(owner)).toBe('anthropic');
  });

  it('stores a provider whose flag is on and key is set', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    flagsOn('ai_provider_gemini');
    const owner = await addAccount();

    const response = await put(await sessionFor(owner), {
      provider: 'gemini',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      offered: ['anthropic', 'gemini'],
      chosen: 'gemini',
    });
    expect(await storedChoice(owner)).toBe('gemini');
  });

  it('refuses a provider whose flag is off, keeping the old choice', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const owner = await addAccount('anthropic');

    const response = await put(await sessionFor(owner), {
      provider: 'openai',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'ai_provider_not_offered',
    });
    expect(await storedChoice(owner)).toBe('anthropic');
  });

  it('stores a built provider for the ops owner while its flag is off', async () => {
    onlyBuiltProviders('anthropic', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const owner = await addAccount(null, OPS_OWNER_EMAIL);

    const response = await put(await sessionFor(owner), {
      provider: 'openai',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      offered: ['anthropic', 'openai'],
      chosen: 'openai',
    });
    expect(await storedChoice(owner)).toBe('openai');
  });

  it('refuses another account that claims the ops owner in its request', async () => {
    onlyBuiltProviders('anthropic', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const opsOwner = await addAccount(null, OPS_OWNER_EMAIL);
    const owner = await addAccount('anthropic');

    const response = await put(await sessionFor(owner), {
      provider: 'openai',
      email: OPS_OWNER_EMAIL,
      userId: opsOwner,
      owner: opsOwner,
    });

    expect(response.status).toBe(400);
    expect(await storedChoice(owner)).toBe('anthropic');
    expect(await storedChoice(opsOwner)).toBeNull();
  });

  it.each([
    { why: 'has no key', built: true, key: '' },
    { why: 'is not built', built: false, key: 'sk-test' },
  ])('refuses the ops owner a provider that $why', async ({ built, key }) => {
    onlyBuiltProviders('anthropic', ...(built ? (['openai'] as const) : []));
    vi.stubEnv('OPENAI_API_KEY', key);
    const owner = await addAccount(null, OPS_OWNER_EMAIL);

    const response = await put(await sessionFor(owner), {
      provider: 'openai',
    });

    expect(response.status).toBe(400);
    expect(await storedChoice(owner)).toBeNull();
  });

  it('refuses a provider whose key is missing', async () => {
    flagsOn('ai_provider_mistral');
    const owner = await addAccount();

    const response = await put(await sessionFor(owner), {
      provider: 'mistral',
    });

    expect(response.status).toBe(400);
    expect(await storedChoice(owner)).toBeNull();
  });

  it.each([['toString'], ['__proto__'], ['claude'], [42], [null]])(
    'refuses %s, which is not a provider',
    async (provider) => {
      const owner = await addAccount();

      const response = await put(await sessionFor(owner), { provider });

      expect(response.status).toBe(400);
      expect(await storedChoice(owner)).toBeNull();
    }
  );
});

describe('aiProviders in GET /api/users/debug/locals', () => {
  it('is null for a signed-out visitor', async () => {
    const body = await (await session()).json();

    expect(body.aiProviders).toBeNull();
  });

  it('lists only Anthropic and no choice for a new account', async () => {
    const owner = await addAccount();

    const body = await (await session(await sessionFor(owner))).json();

    expect(body.aiProviders).toEqual({ offered: ['anthropic'], chosen: null });
  });

  it('carries a stored choice even once it is no longer offered', async () => {
    const owner = await addAccount('openai');

    const body = await (await session(await sessionFor(owner))).json();

    expect(body.aiProviders).toEqual({
      offered: ['anthropic'],
      chosen: 'openai',
    });
  });

  it('lists each provider on offer', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    flagsOn('ai_provider_openai');
    const owner = await addAccount();

    const body = await (await session(await sessionFor(owner))).json();

    expect(body.aiProviders).toEqual({
      offered: ['anthropic', 'openai'],
      chosen: null,
    });
  });

  it.each([
    {
      who: 'the ops owner',
      email: OPS_OWNER_EMAIL,
      offered: ['anthropic', 'openai'],
      ops: true,
    },
    {
      who: 'any other account',
      email: 'learner@example.com',
      offered: ['anthropic'],
      ops: false,
    },
  ])(
    'lists $offered for $who while a built provider has its flag off',
    async ({ email, offered, ops }) => {
      onlyBuiltProviders('anthropic', 'openai');
      vi.stubEnv('OPENAI_API_KEY', 'sk-test');
      const owner = await addAccount(null, email);

      const body = await (await session(await sessionFor(owner))).json();

      expect(body.aiProviders).toEqual({ offered, chosen: null });
      expect(body.features.ops).toBe(ops);
    }
  );
});
