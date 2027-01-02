import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));
const modelCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      messages: {
        create: () => {
          modelCalls.count += 1;
          return Promise.reject(new Error('no model call expected'));
        },
        stream: () => {
          modelCalls.count += 1;
          throw new Error('no model call expected');
        },
      },
    };
  }),
}));

vi.mock('openai', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      chat: {
        completions: {
          create: () => {
            modelCalls.count += 1;
            return Promise.reject(new Error('no model call expected'));
          },
        },
      },
      responses: {
        create: () => {
          modelCalls.count += 1;
          return Promise.reject(new Error('no model call expected'));
        },
      },
    };
  }),
}));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import ChatRouter from './ChatRouter';
import ErrorHandler from './middleware/ErrorHandler';
import { readAiProviderChoicesFromDatabase } from '../test/fakes/aiProviderChoices';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../lib/claude/providers/AiProviderUnavailableError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';

const SECRET = 'chat-ai-provider-route-secret';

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
    t.timestamp('chat_consent_at').nullable();
    t.string('chat_consent_provider').nullable();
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

async function addPayingAccount(aiProvider: string): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email: 'learner@example.com',
    password: 'hash',
    created_at: new Date('2026-12-01T00:00:00Z'),
    ai_provider: aiProvider,
  });
  await holder.db!('user_passes').insert({
    user_id: id,
    kind: 'week',
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  return id;
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

const openaiFlag = { enabled: false };

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(
          key === 'ai_provider_openai' && openaiFlag.enabled ? true : null
        ),
      set: () => Promise.resolve(null),
    },
  });
  modelCalls.count = 0;
  openaiFlag.enabled = false;
  holder.db = await makeDatabase();
  readAiProviderChoicesFromDatabase();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(ChatRouter());
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: () => void
    ) => {
      if (err) {
        ErrorHandler(res, req, err);
      } else {
        next();
      }
    }
  );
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

describe('POST /api/chat/tag-cards with the AI provider stored on the account', () => {
  async function tagCardsAs(owner: number) {
    return fetch(`${base}/api/chat/tag-cards`, {
      method: 'POST',
      headers: {
        cookie: await sessionFor(owner),
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({ cards: [{ front: 'Q', back: 'A' }] }),
    });
  }

  it('answers 409 ai_provider_unavailable for a stored provider that is not offered, with no model call', async () => {
    const owner = await addPayingAccount('openai');

    const response = await tagCardsAs(owner);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: 'ai_provider_unavailable',
      message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
    });
    expect(modelCalls.count).toBe(0);
  });

  it('answers 403 consent_required for an offered provider the user has not consented to, with no model call', async () => {
    openaiFlag.enabled = true;
    const owner = await addPayingAccount('openai');

    const response = await tagCardsAs(owner);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'consent_required' });
    expect(modelCalls.count).toBe(0);
  });
});
