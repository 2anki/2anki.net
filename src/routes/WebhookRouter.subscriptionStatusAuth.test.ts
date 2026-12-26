import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  retrieveSession: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/integrations/stripe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/integrations/stripe')>()),
  getStripe: vi.fn(() => ({
    checkout: {
      sessions: {
        retrieve: (id: string) => holder.retrieveSession?.(id),
      },
    },
  })),
}));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import WebhooksRouter from './WebhookRouter';
import ErrorHandler from './middleware/ErrorHandler';

const BOOLEAN_COLUMNS = new Set(['patreon', 'email_verified', 'active']);

function asPostgresBooleans(row: unknown): unknown {
  if (row == null || typeof row !== 'object' || Array.isArray(row)) {
    return row;
  }
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) =>
      BOOLEAN_COLUMNS.has(key) && typeof value === 'number'
        ? [key, value === 1]
        : [key, value]
    )
  );
}

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    postProcessResponse: (result) =>
      Array.isArray(result)
        ? result.map(asPostgresBooleans)
        : asPostgresBooleans(result),
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.boolean('email_verified');
    t.boolean('patreon');
    t.boolean('ankify_access');
    t.string('stripe_customer_id');
    t.timestamp('created_at').defaultTo(db.fn.now());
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
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  await db.schema.createTable('refunded_payment_intents', (t) => {
    t.string('payment_intent_id').primary();
  });
  return db;
}

type Plan = 'free' | 'subscription' | 'lifetime' | 'comp' | 'pass';

async function signedIn(email: string, plan: Plan) {
  const [id] = await holder.db!('users').insert({
    name: `Name of ${email}`,
    email,
    email_verified: true,
    patreon: plan === 'lifetime',
    ankify_access: plan === 'comp',
  });
  if (plan === 'subscription') {
    await holder.db!('subscriptions').insert({
      email,
      linked_email: email,
      active: true,
    });
  }
  if (plan === 'pass') {
    await holder.db!('user_passes').insert({
      user_id: id,
      kind: '24h',
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_signed_in_pass',
    });
  }
  const token = jwt.sign({ userId: id }, process.env.SECRET as string, {
    jwtid: crypto.randomUUID(),
  });
  await holder.db!('access_tokens').insert({ owner: id, token });
  return { cookie: `token=${token}`, token, id };
}

let server: http.Server;
let base: string;

const subscriptionStatus = (headers: Record<string, string> = {}) =>
  fetch(`${base}/api/stripe/subscription-status`, { headers });

beforeEach(async () => {
  vi.stubEnv('SECRET', 'router-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'router-test-hashing-secret');
  vi.stubEnv('STRIPE_KEY', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  holder.retrieveSession = vi.fn();
  holder.db = await makeDatabase();

  const app = express();
  app.use(WebhooksRouter());
  app.use(cookieParser());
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/stripe/subscription-status, mounted before the global cookie parser as in server.ts', () => {
  it('answers 401 from the authentication middleware to a signed-out caller', async () => {
    const response = await subscriptionStatus();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: 'Authentication required',
    });
  });

  it('refuses a signed-out caller before looking a checkout session up', async () => {
    const response = await fetch(
      `${base}/api/stripe/subscription-status?session_id=cs_test_someone_else`
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: 'Authentication required',
    });
    expect(holder.retrieveSession).not.toHaveBeenCalled();
  });

  it('answers 401 and clears the cookie for a revoked session', async () => {
    const user = await signedIn('revoked@example.com', 'subscription');
    await holder.db!('access_tokens').where({ owner: user.id }).delete();

    const response = await subscriptionStatus({ cookie: user.cookie });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: 'Authentication required',
    });
    expect(response.headers.get('set-cookie')).toMatch(/^token=;/);
  });

  it.each([
    ['free', false],
    ['subscription', true],
    ['lifetime', true],
    ['comp', false],
    ['pass', true],
  ] as const)(
    'returns the same body as before for a signed-in %s user',
    async (plan, hasActiveSubscription) => {
      const email = `${plan}@example.com`;
      const user = await signedIn(email, plan);

      const response = await subscriptionStatus({ cookie: user.cookie });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(
        JSON.stringify({
          authenticated: true,
          hasActiveSubscription,
          user: {
            email,
            name: `Name of ${email}`,
            patreon: plan === 'lifetime',
          },
        })
      );
    }
  );

  it('reads the session cookie among other cookies', async () => {
    const user = await signedIn('cookies@example.com', 'subscription');

    const response = await subscriptionStatus({
      cookie: `theme=dark; ${user.cookie}; anon_id=abc`,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      authenticated: true,
      hasActiveSubscription: true,
    });
  });
});
