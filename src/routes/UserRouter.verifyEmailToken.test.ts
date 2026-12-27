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
import knex from 'knex';

import UserRouter from './UserRouter';
import {
  MagicTokenRepository,
  type MagicTokenPurpose,
} from '../data_layer/MagicTokenRepository';

const EMAIL = 'learner@example.com';
const inFifteenMinutes = () => new Date(Date.now() + 15 * 60 * 1000);

let server: http.Server;
let base: string;
let userId: number;

async function createSchema(db: Knex): Promise<void> {
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.string('password');
    t.boolean('email_verified');
    t.boolean('patreon');
    t.boolean('ankify_access');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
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
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
  });
  for (const table of ['mcp_access_tokens', 'mcp_refresh_tokens', 'api_keys']) {
    await db.schema.createTable(table, (t) => {
      t.integer('user_id');
      t.timestamp('revoked_at');
    });
  }
  for (const table of ['mcp_authorization_codes', 'email_change_tokens']) {
    await db.schema.createTable(table, (t) => {
      t.integer('user_id');
      t.timestamp('consumed_at');
    });
  }
  await db.schema.createTable('ankify_session_tokens', (t) => {
    t.integer('owner');
    t.timestamp('revoked_at');
  });
}

const tokens = () => new MagicTokenRepository(holder.db!);

const issue = (token: string, purpose: MagicTokenPurpose) =>
  tokens().create(token, userId, purpose, inFifteenMinutes());

const clickVerifyLink = (token: string) =>
  fetch(`${base}/api/users/verify/${token}`, { redirect: 'manual' });

const emailVerified = async () =>
  Boolean(
    (await holder.db!('users').where({ id: userId }).first('email_verified'))
      ?.email_verified
  );

beforeEach(async () => {
  vi.stubEnv('SECRET', 'route-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'route-test-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  holder.db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await createSchema(holder.db);
  [userId] = await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: null,
    email_verified: false,
    patreon: false,
    ankify_access: false,
  });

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
  vi.unstubAllEnvs();
});

describe('GET /api/users/verify/:token', () => {
  it('confirms the address and spends an email-verification token', async () => {
    await issue('verify-tok', 'verify_email');

    const res = await clickVerifyLink('verify-tok');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?verified=1');
    expect(await emailVerified()).toBe(true);
    expect((await tokens().findByToken('verify-tok'))?.used_at).not.toBeNull();
  });

  it('refuses an email-verification token stored raw before the deploy', async () => {
    await holder.db!('magic_tokens').insert({
      token: 'raw-verify-tok',
      owner: userId,
      purpose: 'verify_email',
      expires_at: inFifteenMinutes(),
    });

    const res = await clickVerifyLink('raw-verify-tok');

    expect(res.headers.get('location')).toBe('/login?verify_error=expired');
    expect(await emailVerified()).toBe(false);
  });

  it.each<MagicTokenPurpose>(['login', 'password_reset'])(
    'refuses a %s token and leaves it usable for its own flow',
    async (purpose) => {
      await issue('other-flow-tok', purpose);

      const res = await clickVerifyLink('other-flow-tok');

      expect(res.headers.get('location')).toBe('/login?verify_error=expired');
      expect(await emailVerified()).toBe(false);
      expect(await tokens().consumeValidToken('other-flow-tok')).toMatchObject({
        owner: userId,
        purpose,
      });
    }
  );

  it('refuses an email-verification token the second time', async () => {
    await issue('once-tok', 'verify_email');

    await clickVerifyLink('once-tok');
    const second = await clickVerifyLink('once-tok');

    expect(second.headers.get('location')).toBe('/login?verify_error=expired');
  });

  it('honours only one of two simultaneous clicks', async () => {
    await issue('race-tok', 'verify_email');

    const responses = await Promise.all([
      clickVerifyLink('race-tok'),
      clickVerifyLink('race-tok'),
    ]);

    expect(responses.map((res) => res.headers.get('location')).sort()).toEqual([
      '/login?verified=1',
      '/login?verify_error=expired',
    ]);
  });

  it('refuses an expired email-verification token', async () => {
    await tokens().create(
      'old-tok',
      userId,
      'verify_email',
      new Date(Date.now() - 1000)
    );

    const res = await clickVerifyLink('old-tok');

    expect(res.headers.get('location')).toBe('/login?verify_error=expired');
    expect(await emailVerified()).toBe(false);
  });
});
