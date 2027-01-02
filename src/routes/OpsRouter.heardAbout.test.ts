import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../lib/storage/StorageHandler', () => ({ default: class {} }));

vi.mock('../lib/integrations/stripe', () => ({ getStripe: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import OpsRouter from './OpsRouter';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { HeardAboutRepository } from '../data_layer/HeardAboutRepository';

const SECRET = 'ops-heard-about-secret';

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
    t.boolean('email_verified').notNullable().defaultTo(false);
    t.boolean('patreon').defaultTo(false);
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
  });
  return db;
}

async function sessionFor(
  email: string,
  emailVerified = true
): Promise<string> {
  const [owner] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    email_verified: emailVerified,
  });
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(
    HeardAboutRepository.prototype,
    'countByMonthAndCountry'
  ).mockResolvedValue([
    { month: '2026-12', country: 'NO', source: 'other', count: '1' },
  ]);
  vi.spyOn(HeardAboutRepository.prototype, 'listNotes').mockResolvedValue([
    { month: '2026-12', country: 'NO', source: 'other', detail: 'a poster' },
  ]);
  holder.db = await makeDatabase();
  const app = express();
  app.use(cookieParser());
  app.use(OpsRouter());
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

const read = (cookie: string) =>
  fetch(`${base}/api/ops/growth/heard-about`, { headers: { cookie } });

describe('GET /api/ops/growth/heard-about', () => {
  it('answers 404 to a signed-out caller and reads no answers', async () => {
    const res = await read('');

    expect(res.status).toBe(404);
    await expect(res.text()).resolves.toBe('');
    expect(HeardAboutRepository.prototype.listNotes).not.toHaveBeenCalled();
  });

  it('answers 404 to a signed-in account that is not the ops owner', async () => {
    const res = await read(await sessionFor('learner@example.com'));

    expect(res.status).toBe(404);
    await expect(res.text()).resolves.toBe('');
    expect(HeardAboutRepository.prototype.listNotes).not.toHaveBeenCalled();
  });

  it('answers 404 to the ops owner address while it is unconfirmed', async () => {
    const res = await read(await sessionFor(OPS_OWNER_EMAIL, false));

    expect(res.status).toBe(404);
    await expect(res.text()).resolves.toBe('');
    expect(HeardAboutRepository.prototype.listNotes).not.toHaveBeenCalled();
  });

  it('gives the ops owner the counts and notes, uncached', async () => {
    const res = await read(await sessionFor(OPS_OWNER_EMAIL));

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toMatchObject({
      counts: [{ month: '2026-12', country: 'NO', source: 'other', count: 1 }],
      notes: [{ detail: 'a poster' }],
    });
  });
});
