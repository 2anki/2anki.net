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
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import { track } from '../services/events/track';

const SECRET = 'heard-about-route-secret';
const NOW = new Date('2026-12-14T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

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
    t.boolean('email_verified').defaultTo(false);
    t.boolean('patreon').defaultTo(false);
    t.string('stripe_customer_id');
    t.integer('pdf_prints_this_month').defaultTo(0);
    t.timestamp('prints_month_started_at');
    t.timestamp('created_at');
    t.timestamp('last_login_at');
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
  await db.schema.createTable('heard_about_answers', (t) => {
    t.integer('owner').primary();
    t.string('source', 32).nullable();
    t.string('detail', 200).nullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  return db;
}

async function addAccount(daysOld: number): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email: `learner-${daysOld}@example.com`,
    password: 'hash',
    created_at: new Date(NOW.getTime() - daysOld * DAY_MS),
  });
  return id;
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

const storedAnswers = () =>
  holder.db!('heard_about_answers').select('owner', 'source', 'detail');

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('SECRET', SECRET);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.mocked(track).mockClear();
  holder.db = await makeDatabase();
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
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const call = (method: string, cookie = '', body?: unknown) =>
  fetch(`${base}/api/users/me/heard-about`, {
    method,
    headers: {
      cookie,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const askState = async (cookie: string) => {
  const res = await call('GET', cookie);
  return { status: res.status, body: await res.json() };
};

type PlanSetup = (id: number, email: string) => Promise<void>;

const free: PlanSetup = async () => undefined;
const lifetimePatreon: PlanSetup = async (id) => {
  await holder.db!('users').where({ id }).update({ patreon: true });
};
const activeSubscriber: PlanSetup = async (_id, email) => {
  await holder.db!('subscriptions').insert({
    email,
    active: true,
    payload: '{}',
    created_at: NOW,
  });
};
const passHolder: PlanSetup = async (id) => {
  await holder.db!('user_passes').insert({
    user_id: id,
    kind: '7d',
    expires_at: new Date(NOW.getTime() + 10 * DAY_MS),
  });
};

const plans: Array<[string, PlanSetup]> = [
  ['free', free],
  ['lifetime', lifetimePatreon],
  ['subscribed', activeSubscriber],
  ['pass-holding', passHolder],
];

describe('heard-about eligibility does not depend on the plan', () => {
  it.each(plans)(
    'asks a %s account made in the last 30 days',
    async (_label, makePlan) => {
      const id = await addAccount(3);
      await makePlan(id, 'learner-3@example.com');

      await expect(askState(await sessionFor(id))).resolves.toEqual({
        status: 200,
        body: { ask: true },
      });
    }
  );

  it.each(plans)(
    'does not ask a %s account older than 30 days',
    async (_label, makePlan) => {
      const id = await addAccount(31);
      await makePlan(id, 'learner-31@example.com');

      await expect(askState(await sessionFor(id))).resolves.toEqual({
        status: 200,
        body: { ask: false },
      });
    }
  );
});
