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

async function guessTimes(count: number, cookie: string, ip = ATTACKER_IP) {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    statuses.push((await requestChange(cookie, WRONG_PW, ip)).status);
  }
  return statuses;
}

describe('POST /api/users/email-change/request password throttling', () => {
  it('answers 429 after 10 wrong passwords for one account from one network', async () => {
    const session = await addAccount('learner@example.com');

    expect(await guessTimes(10, session)).toEqual(Array(10).fill(401));
    const limited = await requestChange(session, WRONG_PW);

    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('900');
    expect(await limited.json()).toEqual({
      message: 'Too many attempts. Try again later.',
    });
  });

  it('refuses the right password from the throttled network and sends no email', async () => {
    const session = await addAccount('learner@example.com');
    await guessTimes(10, session);

    expect((await requestChange(session, RIGHT_PW)).status).toBe(429);
    expect(holder.sendConfirmation).not.toHaveBeenCalled();
  });

  it('lets the owner change their email from their own network while another is throttled', async () => {
    const session = await addAccount('learner@example.com');
    await guessTimes(10, session);

    const res = await requestChange(session, RIGHT_PW, HOME_IP);

    expect(res.status).toBe(200);
    expect(holder.sendConfirmation).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the right password', RIGHT_PW, 200],
    ['a wrong password', WRONG_PW, 401],
  ])(
    'checks %s without comparing on the main thread',
    async (_label, password, status) => {
      const blockingCompare = vi.spyOn(bcrypt, 'compareSync');
      const session = await addAccount('learner@example.com');

      const res = await requestChange(session, password, HOME_IP);

      expect(res.status).toBe(status);
      expect(blockingCompare).not.toHaveBeenCalled();
    }
  );

  it('does not throttle a different account on the same network', async () => {
    const attacked = await addAccount('learner@example.com');
    const classmate = await addAccount('classmate@example.com');
    await guessTimes(10, attacked);

    expect((await requestChange(classmate, RIGHT_PW)).status).toBe(200);
  });

  it('clears the count when the right password goes through', async () => {
    const session = await addAccount('learner@example.com');
    await guessTimes(9, session);
    expect((await requestChange(session, RIGHT_PW)).status).toBe(200);

    expect(await guessTimes(10, session)).toEqual(Array(10).fill(401));
  });

  it('lets only 10 of 15 parallel guesses reach the password check', async () => {
    const session = await addAccount('learner@example.com');

    const responses = await Promise.all(
      Array.from({ length: 15 }, () => requestChange(session, WRONG_PW))
    );
    const statuses = responses.map((res) => res.status).sort();

    expect(statuses).toEqual([...Array(10).fill(401), ...Array(5).fill(429)]);
  });

  it('counts set_password_first refusals toward the limit', async () => {
    const session = await addAccount('learner@example.com');
    const { id } = await holder.db!('users')
      .where({ email: 'learner@example.com' })
      .first('id');
    await holder.db!('oauth_identities').insert({
      provider: 'google',
      subject: 'google-subject-1',
      user_id: id,
    });

    expect(await guessTimes(10, session)).toEqual(Array(10).fill(403));
    expect((await requestChange(session, WRONG_PW)).status).toBe(429);
  });

  it('does not clear the count on a 400 that comes before the password check', async () => {
    const session = await addAccount('learner@example.com');
    await guessTimes(9, session);

    const sameAddress = await requestChange(
      session,
      RIGHT_PW,
      ATTACKER_IP,
      'learner@example.com'
    );

    expect(sameAddress.status).toBe(400);
    expect((await requestChange(session, WRONG_PW)).status).toBe(429);
  });

  it('opens again once the 15-minute window has passed', async () => {
    const session = await addAccount('learner@example.com');
    await guessTimes(10, session);
    vi.setSystemTime(new Date('2026-12-25T09:15:01Z'));

    expect((await requestChange(session, RIGHT_PW)).status).toBe(200);
  });
});

describe('POST /api/users/email-change/request account-wide cap', () => {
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

  it('refuses the right password after 20 wrong ones over 20 networks and sends no email', async () => {
    const session = await addAccount('learner@example.com');
    expect(await guessFromManyNetworks(20, session)).toEqual(
      Array(20).fill(401)
    );

    const refused = await requestChange(session, RIGHT_PW, HOME_IP);

    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('900');
    expect(await refused.json()).toEqual({
      message: 'Too many attempts. Try again later.',
    });
    expect(holder.sendConfirmation).not.toHaveBeenCalled();
  });

  it('accepts the right password after 19 wrong ones over 19 networks', async () => {
    const session = await addAccount('learner@example.com');
    await guessFromManyNetworks(19, session);

    expect((await requestChange(session, RIGHT_PW, HOME_IP)).status).toBe(200);
  });

  it('does not count attempts the per-network throttle refuses', async () => {
    const session = await addAccount('learner@example.com');
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      statuses.push(
        (await requestChange(session, WRONG_PW, '192.0.2.10')).status
      );
    }

    expect(statuses).toEqual([...Array(10).fill(401), ...Array(15).fill(429)]);
    expect((await requestChange(session, RIGHT_PW, HOME_IP)).status).toBe(200);
  });

  it('does not cap another account', async () => {
    const attacked = await addAccount('learner@example.com');
    const classmate = await addAccount('classmate@example.com');
    await guessFromManyNetworks(20, attacked);

    expect((await requestChange(classmate, RIGHT_PW, HOME_IP)).status).toBe(
      200
    );
  });
});
