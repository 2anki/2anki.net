import { vi, type Mock, type MockInstance } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendMagicLinkEmail: null as Mock | null,
  isRecipientSuppressed: null as Mock | null,
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));
vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));
vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendMagicLinkEmail: (...args: unknown[]) =>
      holder.sendMagicLinkEmail?.(...args),
    isRecipientSuppressed: (...args: unknown[]) =>
      holder.isRecipientSuppressed?.(...args),
  })),
}));
vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import knex from 'knex';

import UserRouter from './UserRouter';
import ErrorHandler from './middleware/ErrorHandler';
import {
  MAX_PENDING_MAGIC_LINK_DELIVERIES,
  resetMagicLinkDeliveriesForTesting,
} from '../services/magicLinkDeliveries';

const EMAIL = 'learner@example.com';
const HOST = '127.0.0.1';
const MAGIC_LINK_REQUESTS_PER_IP = 60;
const NETWORK_LIMITED = {
  message:
    'Too many sign-in links were asked for from this network. Try again in a few minutes.',
  code: 'rate_limited',
};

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
    t.boolean('email_verified');
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.string('token', 128).unique();
    t.integer('owner');
    t.string('purpose', 20);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('expires_at');
    t.timestamp('used_at').nullable();
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('deleted_user_usage', (t) => {
    t.string('email_sha256').primary();
  });
  return db;
}

let server: http.Server;
let base: string;
let info: MockInstance;
let warn: MockInstance;
let error: MockInstance;

beforeEach(async () => {
  resetMagicLinkDeliveriesForTesting();
  vi.stubEnv('SECRET', 'route-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'route-test-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  holder.sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
  holder.isRecipientSuppressed = vi.fn().mockResolvedValue(false);
  holder.db = await makeDatabase();
  await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: 'hash',
    email_verified: true,
  });

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(cookieParser());
  app.use(UserRouter());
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
  base = `http://${HOST}:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  resetMagicLinkDeliveriesForTesting();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function requestLink(
  email: string,
  purpose: 'login' | 'password_reset',
  ip = '198.51.100.1'
): Promise<Response> {
  return fetch(`${base}/api/users/magic-link`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify({ email, purpose }),
  });
}

const cookieAttributes = (res: Response): string[] =>
  res.headers.getSetCookie().map((line) =>
    line
      .split(';')
      .slice(1)
      .map((attribute) => attribute.trim())
      .filter((attribute) => !/^expires=/i.test(attribute))
      .join('; ')
  );

const logged = (spy: MockInstance, outcome: string) =>
  spy.mock.calls.filter(
    ([key, fields]) =>
      key === 'password_reset.magic_link' &&
      (fields as { outcome: string }).outcome === outcome
  );

describe('a magic-link send that fails after the answer', () => {
  it('still answers a sign-in ok and logs the failure without the address or link', async () => {
    holder.sendMagicLinkEmail = vi.fn(
      async (address: string, token: string) => {
        throw new Error(
          `SendGrid refused ${address} for /login/magic/${token}`
        );
      }
    );

    const res = await requestLink(EMAIL, 'login');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'ok' });
    await vi.waitFor(() =>
      expect(logged(error, 'delivery_failed')).toHaveLength(1)
    );
    expect(logged(error, 'delivery_failed')[0]).toEqual([
      'password_reset.magic_link',
      { outcome: 'delivery_failed', purpose: 'login', error: 'Error' },
    ]);
    const everyLogLine = JSON.stringify([
      ...info.mock.calls,
      ...error.mock.calls,
    ]);
    expect(everyLogLine).not.toContain(EMAIL);
    expect(everyLogLine).not.toContain('/login/magic/');
  });
});

describe('a sign-in for a suppressed address after the hourly limit', () => {
  it('answers suppressed on the sixth request', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const res = await requestLink(EMAIL, 'login');
      expect(await res.json()).toEqual({ message: 'ok' });
    }
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(5)
    );
    holder.isRecipientSuppressed = vi.fn().mockResolvedValue(true);

    const sixth = await requestLink(EMAIL, 'login');

    expect(sixth.status).toBe(200);
    expect(await sixth.json()).toEqual({
      message: 'suppressed',
      suppressed: true,
    });
  });
});

async function useUpNetworkBudget(ip = '198.51.100.1'): Promise<void> {
  for (let attempt = 0; attempt < MAGIC_LINK_REQUESTS_PER_IP; attempt += 1) {
    const res = await requestLink(
      `reader${attempt}@example.com`,
      'password_reset',
      ip
    );
    expect(res.status).toBe(200);
  }
}

describe('requests past the per-IP limit', () => {
  it('answer 429 with a try-again message and queue no delivery', async () => {
    const addresses = Array.from(
      { length: MAGIC_LINK_REQUESTS_PER_IP + 1 },
      (_, i) => `reader${i}@example.com`
    );
    await holder.db!('users').insert(
      addresses.map((email) => ({
        name: 'Reader',
        email,
        password: 'hash',
        email_verified: true,
      }))
    );
    for (const email of addresses.slice(0, MAGIC_LINK_REQUESTS_PER_IP)) {
      expect((await requestLink(email, 'password_reset')).status).toBe(200);
    }
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(
        MAGIC_LINK_REQUESTS_PER_IP
      )
    );

    const limited = await requestLink(
      addresses[MAGIC_LINK_REQUESTS_PER_IP],
      'password_reset'
    );
    const elsewhere = await requestLink(EMAIL, 'password_reset', '203.0.113.9');

    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual(NETWORK_LIMITED);
    expect(limited.headers.getSetCookie()).toEqual([]);
    expect(logged(info, 'ip_rate_limited')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'ip_rate_limited', purpose: 'password_reset' },
      ],
    ]);
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(
        MAGIC_LINK_REQUESTS_PER_IP + 1
      )
    );
    expect(elsewhere.status).toBe(200);
    expect(
      holder.sendMagicLinkEmail?.mock.calls.map(([address]) => address)
    ).not.toContain(addresses[MAGIC_LINK_REQUESTS_PER_IP]);
  });

  it('answer an existing, an unknown and a reset address the same way', async () => {
    await useUpNetworkBudget();

    const existing = await requestLink(EMAIL, 'login');
    const unknown = await requestLink('nobody@example.com', 'login');
    const reset = await requestLink(EMAIL, 'password_reset');

    for (const res of [existing, unknown, reset]) {
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual(NETWORK_LIMITED);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });
});

describe('a sign-in for a suppressed address past the per-IP limit', () => {
  it('answers 429 like any address and does not reveal the suppression', async () => {
    await useUpNetworkBudget();
    holder.isRecipientSuppressed = vi.fn().mockResolvedValue(true);

    const suppressed = await requestLink(EMAIL, 'login');
    const unknown = await requestLink('nobody@example.com', 'login');

    expect(suppressed.status).toBe(429);
    expect(await suppressed.json()).toEqual(NETWORK_LIMITED);
    expect(unknown.status).toBe(429);
    expect(await unknown.json()).toEqual(NETWORK_LIMITED);
    expect(holder.isRecipientSuppressed).not.toHaveBeenCalled();

    const otherNetwork = await requestLink(EMAIL, 'login', '203.0.113.9');
    expect(await otherNetwork.json()).toEqual({
      message: 'suppressed',
      suppressed: true,
    });
  });

  it('learns it is suppressed once the window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await useUpNetworkBudget();
    holder.isRecipientSuppressed = vi.fn().mockResolvedValue(true);
    expect((await requestLink(EMAIL, 'login')).status).toBe(429);

    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    const later = await requestLink(EMAIL, 'login');

    expect(later.status).toBe(200);
    expect(await later.json()).toEqual({
      message: 'suppressed',
      suppressed: true,
    });
  });
});

describe('requests past the pending-delivery cap', () => {
  it('answer like any other request and log queue_full without the address', async () => {
    holder.sendMagicLinkEmail = vi.fn(() => new Promise(() => undefined));
    const ipFor = (attempt: number) =>
      `198.51.100.${Math.floor(attempt / MAGIC_LINK_REQUESTS_PER_IP) + 10}`;
    const queued: Response[] = [];
    for (
      let attempt = 0;
      attempt < MAX_PENDING_MAGIC_LINK_DELIVERIES;
      attempt += 1
    ) {
      queued.push(await requestLink(EMAIL, 'password_reset', ipFor(attempt)));
    }

    const overflow = await requestLink(
      EMAIL,
      'password_reset',
      ipFor(MAX_PENDING_MAGIC_LINK_DELIVERIES)
    );

    expect(overflow.status).toBe(200);
    expect(await overflow.json()).toEqual(await queued[0].json());
    expect(cookieAttributes(overflow)).toEqual(cookieAttributes(queued[0]));
    expect(logged(warn, 'queue_full')).toEqual([
      [
        'password_reset.magic_link',
        { outcome: 'queue_full', purpose: 'password_reset' },
      ],
    ]);
  });
});
