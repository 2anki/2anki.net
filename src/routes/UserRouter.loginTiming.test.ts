import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendMagicLinkEmail: vi.fn().mockResolvedValue({ suppressed: false }),
    isRecipientSuppressed: async () => false,
  })),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import knex from 'knex';

import UserRouter from './UserRouter';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import ErrorHandler from './middleware/ErrorHandler';

import { retiredPassword } from '../lib/User/retiredPassword';
import { answerDummyPasswordComparesInstantly } from '../test/fastDummyPasswordCompare';

const KNOWN_PLAIN = 'victim@example.com';
const UNKNOWN_PLAIN = 'stranger@example.com';
const LEGACY_GOOGLE = 'legacy.google@example.com';
const OAUTH_ONLY = 'apple.only@example.com';
const RETIRED_WITH_EARLIER = 'retired@example.com';
const RETIRED_WITHOUT_EARLIER = 'retired.empty@example.com';
const SAMPLE_PW = '12345678';
const WRONG_PW = '87654321';
const SCHOOL_IP = '203.0.113.7';
const BCRYPTJS_HASHES_ONLY_AT_LENGTH = 60;

type SqliteConnection = {
  function: (
    name: string,
    options: { deterministic: boolean },
    implementation: (value: string | null) => string | null
  ) => void;
};

function postgresLikeLower(value: string | null): string | null {
  if (value == null) {
    return null;
  }
  return Array.from(value)
    .map((char) => (char === '\u0130' ? 'i' : char.toLowerCase()))
    .join('');
}

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate: (
        connection: SqliteConnection,
        done: (error: Error | null, connection: SqliteConnection) => void
      ) => {
        connection.function(
          'lower',
          { deterministic: true },
          postgresLikeLower
        );
        done(null, connection);
      },
    },
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.string('password');
    t.boolean('email_verified');
    t.boolean('patreon').defaultTo(false);
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token');
  });
  await createPasswordAttemptsTable(db);
  return db;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T09:00:00Z'));
  vi.stubEnv('SECRET', 'login-throttle-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'login-throttle-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  holder.db = await makeDatabase();
  await holder.db('users').insert(
    [
      [KNOWN_PLAIN, bcrypt.hashSync(SAMPLE_PW, 4)],
      [LEGACY_GOOGLE, 'google-account-without-a-password'],
      [OAUTH_ONLY, bcrypt.hashSync(crypto.randomUUID(), 4)],
      [RETIRED_WITH_EARLIER, retiredPassword(bcrypt.hashSync(SAMPLE_PW, 4))],
      [RETIRED_WITHOUT_EARLIER, retiredPassword(null)],
    ].map(([email, password]) => ({
      name: email,
      email,
      password,
      email_verified: true,
    }))
  );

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
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function login(email: string, secret: string) {
  return fetch(`${base}/api/users/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': SCHOOL_IP,
    },
    body: JSON.stringify({ email, password: secret }),
  });
}

function countFullPasswordCompares(run: () => Promise<unknown>) {
  const compare = vi.spyOn(bcrypt, 'compare');
  return run().then(
    () =>
      compare.mock.calls.filter(
        ([, hash]) => hash.length === BCRYPTJS_HASHES_ONLY_AT_LENGTH
      ).length
  );
}

const refused = { message: 'Wrong email or password.' };

describe('POST /api/users/login compares passwords without blocking the event loop', () => {
  it.each([
    ['an unknown address', UNKNOWN_PLAIN, WRONG_PW, 401],
    ['a known account, wrong password', KNOWN_PLAIN, WRONG_PW, 401],
    ['a legacy Google account', LEGACY_GOOGLE, WRONG_PW, 401],
    ['a retired password, typed again', RETIRED_WITH_EARLIER, SAMPLE_PW, 401],
    [
      'a retired account with no earlier password',
      RETIRED_WITHOUT_EARLIER,
      WRONG_PW,
      401,
    ],
    ['a known account, right password', KNOWN_PLAIN, SAMPLE_PW, 200],
  ])(
    'answers %s with the yielding compare and never compareSync',
    async (_label, email, secret, expectedStatus) => {
      const blockingCompare = vi.spyOn(bcrypt, 'compareSync');
      const yieldingCompare = vi.spyOn(bcrypt, 'compare');

      const response = await login(email, secret);
      await response.json();

      expect(response.status).toBe(expectedStatus);
      expect(blockingCompare).not.toHaveBeenCalled();
      expect(yieldingCompare.mock.calls.length).toBeGreaterThan(0);
    }
  );
});

describe('POST /api/users/login costs one full password compare whether or not the account exists', () => {
  it.each([
    ['an unknown address', UNKNOWN_PLAIN, WRONG_PW, refused],
    ['a known account, wrong password', KNOWN_PLAIN, WRONG_PW, refused],
    ['a legacy Google account', LEGACY_GOOGLE, WRONG_PW, refused],
    [
      'an account that signs in only with Google or Apple',
      OAUTH_ONLY,
      WRONG_PW,
      refused,
    ],
    [
      'a retired password, typed again',
      RETIRED_WITH_EARLIER,
      SAMPLE_PW,
      refused,
    ],
    [
      'a retired password, something else typed',
      RETIRED_WITH_EARLIER,
      WRONG_PW,
      refused,
    ],
    [
      'a retired account with no earlier password',
      RETIRED_WITHOUT_EARLIER,
      WRONG_PW,
      refused,
    ],
  ])(
    'refuses %s with a 401 after one full compare',
    async (_label, email, secret, body) => {
      let status = 0;
      let received: unknown;
      const compares = await countFullPasswordCompares(async () => {
        const response = await login(email, secret);
        status = response.status;
        received = await response.json();
      });

      expect(status).toBe(401);
      expect(received).toEqual(body);
      expect(compares).toBe(1);
    }
  );

  it('signs a known account in after one full compare', async () => {
    let status = 0;
    let received: unknown;
    const compares = await countFullPasswordCompares(async () => {
      const response = await login(KNOWN_PLAIN, SAMPLE_PW);
      status = response.status;
      received = await response.json();
    });

    expect(status).toBe(200);
    expect(received).toEqual(
      expect.objectContaining({ token: expect.any(String) })
    );
    expect(compares).toBe(1);
  });

  it.each([
    ['a known account', KNOWN_PLAIN],
    ['an unknown address', UNKNOWN_PLAIN],
  ])(
    'runs no compare for %s once the throttle answers 429',
    async (_label, email) => {
      const warmUp = answerDummyPasswordComparesInstantly();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await login(email, WRONG_PW);
      }
      warmUp.mockRestore();
      let status = 0;
      const compares = await countFullPasswordCompares(async () => {
        status = (await login(email, WRONG_PW)).status;
      });

      expect(status).toBe(429);
      expect(compares).toBe(0);
    }
  );
});
