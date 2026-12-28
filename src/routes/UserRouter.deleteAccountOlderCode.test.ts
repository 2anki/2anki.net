import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendDeletionCode: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendAccountDeletionCodeEmail: (...args: unknown[]) =>
      holder.sendDeletionCode?.(...args),
    sendAccountDeletedNoticeEmail: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: async () => false,
  })),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import UsersService from '../services/UsersService';
import { SubscriptionService } from '../services/SubscriptionService';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import { answerDummyPasswordComparesInstantly } from '../test/fastDummyPasswordCompare';

const SECRET = 'delete-account-older-code-secret';
const HOME_IP = '198.51.100.20';
const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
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
    t.boolean('email_verified').defaultTo(true);
    t.boolean('patreon').defaultTo(false);
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('oauth_identities', (t) => {
    t.increments('id');
    t.string('provider');
    t.string('subject');
    t.integer('user_id');
    t.string('refresh_token');
  });
  await db.schema.createTable('account_deletion_codes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('code_hash');
    t.timestamp('expires_at');
    t.timestamp('used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
  });
  await createPasswordAttemptsTable(db);
  return db;
}

let server: http.Server;
let base: string;
let deleteUser: Mock;
let hasPlanOutOfReach: Mock;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T09:00:00Z'));
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'delete-account-older-code-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  answerDummyPasswordComparesInstantly();
  holder.sendDeletionCode = vi.fn().mockResolvedValue(undefined);
  deleteUser = vi
    .spyOn(UsersService.prototype, 'deleteUser')
    .mockResolvedValue(undefined as never) as unknown as Mock;
  vi.spyOn(SubscriptionService, 'cancelUserSubscriptions').mockResolvedValue(
    undefined as never
  );
  hasPlanOutOfReach = vi
    .spyOn(SubscriptionService, 'hasPlanOutOfReach')
    .mockResolvedValue(false) as unknown as Mock;
  holder.db = await makeDatabase();
  const app = express();
  app.set('trust proxy', 1);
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
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function requestCode(cookie: string) {
  return fetch(`${base}/api/users/delete-account/code`, {
    method: 'POST',
    headers: { ...BROWSER_HEADERS, cookie, 'x-forwarded-for': HOME_IP },
  });
}

function deleteWithCode(cookie: string, code: string) {
  return fetch(`${base}/api/users/delete-account`, {
    method: 'POST',
    headers: {
      ...BROWSER_HEADERS,
      cookie,
      'x-forwarded-for': HOME_IP,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ code }),
  });
}

describe('the emailed deletion code', () => {
  it('refuses an older code once a newer one was used', async () => {
    const [id] = await holder.db!('users').insert({
      name: 'Learner',
      email: 'google-user@example.com',
      password: bcrypt.hashSync('random-uuid-nobody-knows', 4),
    });
    const token = jwt.sign({ userId: id, client: 'web' }, SECRET, {
      expiresIn: '30d',
    });
    await holder.db!('access_tokens').insert({ token, owner: id });
    const session = `token=${token}`;
    vi.spyOn(crypto, 'randomInt')
      .mockImplementationOnce(() => 123456)
      .mockImplementationOnce(() => 654321);
    await requestCode(session);
    await requestCode(session);
    hasPlanOutOfReach.mockResolvedValueOnce(true);
    expect((await deleteWithCode(session, '654321')).status).toBe(409);

    const older = await deleteWithCode(session, '123456');

    expect(older.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
