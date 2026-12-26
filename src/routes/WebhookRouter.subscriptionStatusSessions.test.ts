import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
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
    checkout: { sessions: { retrieve: vi.fn() } },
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

const AUTO_SYNC_PRODUCT = 'prod_auto_sync_test';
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
    t.string('stripe_product_id');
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
  await db.schema.createTable('anonymous_passes', (t) => {
    t.increments('id');
    t.string('stripe_session_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('payment_intent_id');
    t.integer('claimed_by_user_id');
    t.string('buyer_email_hash');
    t.timestamp('activated_at');
  });
  return db;
}

async function insertUser(email: string) {
  const [id] = await holder.db!('users').insert({
    name: `Name of ${email}`,
    email,
    email_verified: true,
    patreon: false,
    ankify_access: false,
  });
  return id as number;
}

async function storeSession(id: number, token: string) {
  await holder.db!('access_tokens').insert({ owner: id, token });
  return `token=${token}`;
}

let server: http.Server;
let base: string;

const subscriptionStatus = (cookie: string) =>
  fetch(`${base}/api/stripe/subscription-status`, { headers: { cookie } });

beforeEach(async () => {
  vi.stubEnv('SECRET', 'router-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'router-test-hashing-secret');
  vi.stubEnv('STRIPE_KEY', '');
  vi.stubEnv('AUTO_SYNC_PRODUCT_ID', AUTO_SYNC_PRODUCT);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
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

describe('GET /api/stripe/subscription-status session cases through the real router', () => {
  it('returns the same body as before for a signed-in Auto Sync subscriber', async () => {
    const email = 'autosync@example.com';
    const id = await insertUser(email);
    await holder.db!('subscriptions').insert({
      email,
      linked_email: email,
      active: true,
      stripe_product_id: AUTO_SYNC_PRODUCT,
    });
    const token = jwt.sign({ userId: id }, process.env.SECRET as string, {
      jwtid: crypto.randomUUID(),
    });
    const cookie = await storeSession(id, token);

    const response = await subscriptionStatus(cookie);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      JSON.stringify({
        authenticated: true,
        hasActiveSubscription: true,
        user: { email, name: `Name of ${email}`, patreon: false },
      })
    );
  });

  it('answers 401 to an anonymous pass holder sending X-Pass-Token without an account', async () => {
    await holder.db!('anonymous_passes').insert({
      stripe_session_id: 'cs_anonymous_pass',
      kind: '24h',
      expires_at: new Date('2999-01-01T00:00:00Z'),
      payment_intent_id: 'pi_anonymous_pass',
      activated_at: new Date('2026-01-01T00:00:00Z'),
    });

    const response = await fetch(`${base}/api/stripe/subscription-status`, {
      headers: { 'x-pass-token': 'cs_anonymous_pass' },
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: 'Authentication required',
    });
  });

  it('answers 401 and clears the cookie for an expired session token', async () => {
    const id = await insertUser('expired@example.com');
    const token = jwt.sign(
      {
        userId: id,
        exp: Math.floor(new Date('2020-01-01T00:00:00Z').getTime() / 1000),
      },
      process.env.SECRET as string,
      { jwtid: crypto.randomUUID() }
    );
    const cookie = await storeSession(id, token);

    const response = await subscriptionStatus(cookie);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: 'Authentication required',
    });
    expect(response.headers.get('set-cookie')).toMatch(/^token=;/);
  });
});
