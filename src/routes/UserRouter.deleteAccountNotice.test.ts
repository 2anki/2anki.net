import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  send: vi.fn().mockResolvedValue([{ statusCode: 202 }, {}]),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: holder.send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import UsersService from '../services/UsersService';
import { SubscriptionService } from '../services/SubscriptionService';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import { getEmailStrings } from '../services/EmailService/i18n';

const SECRET = 'delete-account-notice-secret';
const APP_HEADERS = {
  'user-agent': '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0',
  origin: 'https://2anki.net',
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
    t.string('language');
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
  await db.schema.createTable('suppression_events', (t) => {
    t.increments('id');
    t.string('email_hash');
    t.string('event_type');
    t.timestamp('event_at').defaultTo(db.fn.now());
  });
  await createPasswordAttemptsTable(db);
  return db;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'delete-account-notice-hashing-secret');
  vi.stubEnv('SENDGRID_API_KEY', 'test-key');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  holder.send.mockClear();
  holder.db = await makeDatabase();
  vi.spyOn(UsersService.prototype, 'deleteUser').mockImplementation(
    async (owner) => {
      await holder.db!('users').where({ id: owner }).del();
    }
  );
  vi.spyOn(SubscriptionService, 'cancelUserSubscriptions').mockResolvedValue(
    undefined as never
  );
  vi.spyOn(SubscriptionService, 'hasPlanOutOfReach').mockResolvedValue(false);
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
  vi.restoreAllMocks();
});

async function appSessionFor(language: string): Promise<string> {
  const [id] = await holder.db!('users').insert({
    name: 'Lernende',
    email: 'lernende@example.com',
    language,
  });
  const token = jwt.sign({ userId: id, client: 'app' }, SECRET, {
    expiresIn: '30d',
  });
  await holder.db!('access_tokens').insert({ token, owner: id });
  return `token=${token}`;
}

function bareAppDelete(cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${base}/api/users/delete-account`,
      { method: 'POST', headers: { ...APP_HEADERS, cookie } },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      }
    );
    request.on('error', reject);
    request.end();
  });
}

describe('the notice after the iOS/Mac app deletes an account', () => {
  it("is written in the deleted account's language", async () => {
    const cookie = await appSessionFor('de');

    const status = await bareAppDelete(cookie);

    expect(status).toBe(200);
    expect(holder.send).toHaveBeenCalledTimes(1);
    expect(holder.send.mock.calls[0][0]).toMatchObject({
      to: 'lernende@example.com',
      subject: getEmailStrings('de').accountDeletedNotice.subject,
    });
    expect(await holder.db!('users').count('* as n')).toEqual([{ n: 0 }]);
  });
});
