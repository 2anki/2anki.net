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
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';

const SECRET = 'login-redirect-secret';
const EMAIL = 'learner@example.com';
const SAMPLE_PW = '12345678';

const REDIRECT_CASES: [string, string][] = [
  ['https://2anki.net', 'https://2anki.net'],
  ['https://2anki.com', 'https://2anki.com'],
  ['https://notion.2anki.com', 'https://notion.2anki.com'],
  ['https://dev.notion2anki.alemayhu.com', '/upload'],
  ['https://dev.2anki.net', '/upload'],
  ['https://notion.2anki.net', '/upload'],
  ['https://dev.notion.2anki.net', '/upload'],
  ['https://staging.2anki.net', '/upload'],
  ['https://app.2anki.net', '/upload'],
  ['https://templates.2anki.net/', '/upload'],
  ['https://unknown.example', '/upload'],
  ['/downloads', '/downloads'],
  [
    '/rules/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d?returnTo=%2Ffavorites',
    '/rules/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d?returnTo=%2Ffavorites',
  ],
  ['/rules/%2F%2Fevil.com', '/upload'],
];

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
    t.boolean('patreon').defaultTo(false);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await createPasswordAttemptsTable(db);
  return db;
}

let server: http.Server;
let base: string;
let userId: number;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'login-redirect-hashing-secret');
  holder.db = await makeDatabase();
  [userId] = await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: bcrypt.hashSync(SAMPLE_PW, 4),
    email_verified: true,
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

describe('POST /api/users/login with a redirect', () => {
  it.each(REDIRECT_CASES)(
    'a signed-out password sign-in with redirect=%s lands on %s',
    async (redirect, expected) => {
      const response = await fetch(
        `${base}/api/users/login?redirect=${encodeURIComponent(redirect)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: EMAIL, password: SAMPLE_PW }),
        }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ redirect: expected });
    }
  );
});

describe('GET /login with a redirect', () => {
  it.each(REDIRECT_CASES)(
    'a signed-in visitor with redirect=%s is sent to %s',
    async (redirect, expected) => {
      const session = jwt.sign({ userId }, SECRET);
      await holder.db!('access_tokens').insert({
        token: session,
        owner: userId,
      });

      const response = await fetch(
        `${base}/login?redirect=${encodeURIComponent(redirect)}`,
        { headers: { cookie: `token=${session}` }, redirect: 'manual' }
      );

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(expected);
    }
  );
});
