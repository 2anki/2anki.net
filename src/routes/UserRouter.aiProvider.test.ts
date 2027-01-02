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

// Postgres hands a jsonb column back as an object, sqlite as its text.
function withParsedCardOptions(result: unknown): unknown {
  if (Array.isArray(result)) return result.map(withParsedCardOptions);
  if (result == null || typeof result !== 'object') return result;
  const row = result as Record<string, unknown>;
  return typeof row.card_options === 'string'
    ? { ...row, card_options: JSON.parse(row.card_options) }
    : row;
}

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    postProcessResponse: withParsedCardOptions,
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
  email = 'learner@example.com',
  emailVerified = true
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

const storedOptions = async (owner: number) =>
  (await holder.db!('users').where({ id: owner }).first('card_options'))
    ?.card_options ?? null;

const saveOptions = (owner: number, options: Record<string, string>) =>
  holder.db!('users')
    .where({ id: owner })
    .update({ card_options: JSON.stringify(options) });

const AI_ON = {
  deckName: 'Biology',
  'claude-ai-flashcards': 'true',
  'image-quiz-html-to-anki': 'true',
  'ai-choice-at': '1790000000',
};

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

  it('refuses the ops owner address while it is unconfirmed', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const owner = await addAccount(null, OPS_OWNER_EMAIL, false);

    const response = await put(await sessionFor(owner), {
      provider: 'openai',
    });

    expect(response.status).toBe(400);
    expect(await storedChoice(owner)).toBeNull();
  });

  it('refuses another account that claims the ops owner in its request', async () => {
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

describe('the upload AI setting when the AI provider is saved', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    flagsOn('ai_provider_openai');
  });

  it.each([
    { from: null, to: 'openai' },
    { from: 'anthropic', to: 'openai' },
    { from: 'openai', to: 'anthropic' },
  ])('is turned off on a change from $from to $to', async ({ from, to }) => {
    const owner = await addAccount(from);
    await saveOptions(owner, AI_ON);
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_999);

    const response = await put(await sessionFor(owner), { provider: to });

    expect(response.status).toBe(200);
    expect(await storedChoice(owner)).toBe(to);
    expect(await storedOptions(owner)).toEqual({
      deckName: 'Biology',
      'claude-ai-flashcards': 'false',
      'image-quiz-html-to-anki': 'false',
      'ai-choice-at': '1800000000',
    });
  });

  it('is stored as off for an account that had saved no settings', async () => {
    const owner = await addAccount();
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

    await put(await sessionFor(owner), { provider: 'openai' });

    expect(await storedOptions(owner)).toEqual({
      'claude-ai-flashcards': 'false',
      'image-quiz-html-to-anki': 'false',
      'ai-choice-at': '1800000000',
    });
  });

  it("turns only this account's setting off", async () => {
    const other = await addAccount('anthropic', 'other@example.com');
    await saveOptions(other, AI_ON);
    const owner = await addAccount('anthropic');

    await put(await sessionFor(owner), { provider: 'openai' });

    expect(await storedOptions(other)).toEqual(AI_ON);
    expect(await storedChoice(other)).toBe('anthropic');
  });

  it.each([
    { from: null, to: 'anthropic' },
    { from: 'anthropic', to: 'anthropic' },
    { from: 'openai', to: 'openai' },
  ])('is kept when $from is saved again as $to', async ({ from, to }) => {
    const owner = await addAccount(from);
    await saveOptions(owner, AI_ON);

    const response = await put(await sessionFor(owner), { provider: to });

    expect(response.status).toBe(200);
    expect(await storedOptions(owner)).toEqual(AI_ON);
  });

  it.each(['card_options', 'ai_provider'])(
    'stays with the old provider when %s cannot be written',
    async (column) => {
      const owner = await addAccount('anthropic');
      await saveOptions(owner, AI_ON);
      const cookie = await sessionFor(owner);
      await holder.db!.raw(
        `create trigger refuse_write before update of ${column} on users begin select raise(abort, 'refused'); end`
      );

      const response = await put(cookie, { provider: 'openai' });

      expect(response.status).toBe(500);
      expect(await storedChoice(owner)).toBe('anthropic');
      expect(await storedOptions(owner)).toEqual(AI_ON);
    }
  );
});

describe('the upload AI setting in the saved preferences', () => {
  it.each([null, 'anthropic', 'openai'])(
    'comes back with the AI provider it is for when that is %s',
    async (stored) => {
      const owner = await addAccount(stored);
      await saveOptions(owner, AI_ON);

      const response = await fetch(`${base}/api/users/me/preferences`, {
        headers: { cookie: await sessionFor(owner) },
      });

      expect(await response.json()).toMatchObject({
        aiProvider: stored,
        cardOptions: AI_ON,
      });
    }
  );

  it.each([
    { stored: null, kept: AI_ON },
    { stored: 'anthropic', kept: AI_ON },
    {
      stored: 'openai',
      kept: { deckName: 'Biology', 'ai-choice-at': '1790000000' },
    },
  ])(
    'takes over settings made before sign-in as $kept for an account on $stored',
    async ({ stored, kept }) => {
      const owner = await addAccount(stored);

      const response = await fetch(`${base}/api/users/me/preferences/migrate`, {
        method: 'POST',
        headers: {
          cookie: await sessionFor(owner),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ cardOptions: AI_ON }),
      });

      expect(response.status).toBe(200);
      expect(await storedOptions(owner)).toEqual(kept);
    }
  );
});

describe('the upload AI setting a page saves', () => {
  const savePreferences = (cookie: string, body: unknown) =>
    fetch(`${base}/api/users/me/preferences`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it.each([
    { page: 'a stale tab', sent: { agreedAiProvider: 'anthropic' } },
    { page: 'an older page', sent: {} },
  ])(
    'stays off after a switch to OpenAI when $page sends its old options',
    async ({ sent }) => {
      vi.stubEnv('OPENAI_API_KEY', 'sk-test');
      flagsOn('ai_provider_openai');
      const owner = await addAccount('anthropic');
      await saveOptions(owner, AI_ON);
      const cookie = await sessionFor(owner);
      await put(cookie, { provider: 'openai' });

      const response = await savePreferences(cookie, {
        cardOptions: { ...AI_ON, deckName: 'Chemistry' },
        ...sent,
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        aiProvider: 'openai',
        cardOptions: {
          deckName: 'Chemistry',
          'claude-ai-flashcards': 'false',
          'image-quiz-html-to-anki': 'false',
        },
      });
      expect(await storedOptions(owner)).toMatchObject({
        'claude-ai-flashcards': 'false',
        'image-quiz-html-to-anki': 'false',
      });
    }
  );

  it.each([
    { stored: null, sent: {} },
    { stored: null, sent: { agreedAiProvider: 'anthropic' } },
    { stored: 'anthropic', sent: {} },
    { stored: 'openai', sent: { agreedAiProvider: 'openai' } },
  ])(
    'is turned on for an account on $stored when the page sends $sent',
    async ({ stored, sent }) => {
      const owner = await addAccount(stored);
      await saveOptions(owner, { template: 'custom' });

      await savePreferences(await sessionFor(owner), {
        cardOptions: AI_ON,
        ...sent,
      });

      expect(await storedOptions(owner)).toEqual({
        template: 'custom',
        ...AI_ON,
      });
    }
  );

  it('is turned off by any page, whatever company it names', async () => {
    const owner = await addAccount('openai');
    await saveOptions(owner, AI_ON);

    await savePreferences(await sessionFor(owner), {
      cardOptions: { 'claude-ai-flashcards': 'false' },
      agreedAiProvider: 'anthropic',
    });

    expect(await storedOptions(owner)).toEqual({
      ...AI_ON,
      'claude-ai-flashcards': 'false',
    });
  });

  it("saves the app's options and leaves AI as it was for an account on OpenAI", async () => {
    const owner = await addAccount('openai');
    await saveOptions(owner, AI_ON);

    const response = await savePreferences(await sessionFor(owner), {
      cardOptions: { deckName: 'Chemistry', template: 'custom' },
    });

    expect(response.status).toBe(200);
    expect(await storedOptions(owner)).toEqual({
      ...AI_ON,
      deckName: 'Chemistry',
      template: 'custom',
    });
    expect(await storedChoice(owner)).toBe('openai');
  });

  it('refuses a company that is not text', async () => {
    const owner = await addAccount('openai');

    const response = await savePreferences(await sessionFor(owner), {
      cardOptions: AI_ON,
      agreedAiProvider: ['openai'],
    });

    expect(response.status).toBe(400);
    expect(await storedOptions(owner)).toBeNull();
  });
});

describe('aiProviders in GET /api/users/debug/locals', () => {
  it('is null for a signed-out visitor', async () => {
    const body = await (await session()).json();

    expect(body.aiProviders).toBeNull();
    expect(body.features.ops).toBe(false);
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
      confirmed: true,
      offered: ['anthropic', 'openai'],
      ops: true,
    },
    {
      who: 'the ops owner address while it is unconfirmed',
      email: OPS_OWNER_EMAIL,
      confirmed: false,
      offered: ['anthropic'],
      ops: false,
    },
    {
      who: 'any other account',
      email: 'learner@example.com',
      confirmed: true,
      offered: ['anthropic'],
      ops: false,
    },
  ])(
    'lists $offered for $who while a built provider has its flag off',
    async ({ email, confirmed, offered, ops }) => {
      vi.stubEnv('OPENAI_API_KEY', 'sk-test');
      const owner = await addAccount(null, email, confirmed);

      const body = await (await session(await sessionFor(owner))).json();

      expect(body.aiProviders).toEqual({ offered, chosen: null });
      expect(body.features.ops).toBe(ops);
    }
  );
});
