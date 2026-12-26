import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendConfirmation: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendEmailChangeConfirmationEmail: (...args: unknown[]) =>
      holder.sendConfirmation?.(...args),
    sendEmailChangeNotificationEmail: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: async () => false,
  })),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';

const SECRET = 'email-change-throttle-secret';
const RIGHT_PW = 'correct-horse-battery';
const WRONG_PW = 'not-the-password';
const HOME_IP = '198.51.100.20';
const ATTACKER_IP = '203.0.113.7';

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
    t.string('stripe_customer_id');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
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
  });
  await db.schema.createTable('email_change_tokens', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('new_email');
    t.string('token_hash');
    t.timestamp('expires_at');
    t.timestamp('consumed_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.increments('id');
    t.integer('owner').unique();
    t.string('token');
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
  await createPasswordAttemptsTable(db);
  return db;
}

async function addAccount(email: string): Promise<string> {
  const [owner] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    password: bcrypt.hashSync(RIGHT_PW, 4),
  });
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T09:00:00Z'));
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'email-change-throttle-hashing-secret');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  holder.sendConfirmation = vi.fn().mockResolvedValue(undefined);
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

function requestChange(
  cookie: string,
  password: string,
  ip = ATTACKER_IP,
  newEmail = 'new-address@example.com'
) {
  return fetch(`${base}/api/users/email-change/request`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify({ new_email: newEmail, password }),
  });
}

const ipFor = (attempt: number) => `198.51.${100 + attempt}.${attempt + 1}`;

async function guessFromManyNetworks(count: number, cookie: string) {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    statuses.push(
      (await requestChange(cookie, WRONG_PW, ipFor(attempt))).status
    );
  }
  return statuses;
}

describe('POST /api/users/email-change/request account-wide count', () => {
  it('clears the count when the right password goes through', async () => {
    const session = await addAccount('learner@example.com');
    await guessFromManyNetworks(19, session);
    expect((await requestChange(session, RIGHT_PW, HOME_IP)).status).toBe(200);

    expect(await guessFromManyNetworks(19, session)).toEqual(
      Array(19).fill(401)
    );
    expect((await requestChange(session, RIGHT_PW, HOME_IP)).status).toBe(200);
  });

  it('refuses with a server error and sends no email when the attempt store fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const session = await addAccount('learner@example.com');
    await holder.db!.schema.dropTable('password_attempts');

    const response = await requestChange(session, RIGHT_PW, HOME_IP);

    expect(response.status).toBe(500);
    expect(holder.sendConfirmation).not.toHaveBeenCalled();
  });
});
