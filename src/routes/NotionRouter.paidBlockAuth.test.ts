import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  deleteBlock: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('@notionhq/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@notionhq/client')>()),
  Client: class {
    blocks = {
      delete: (args: unknown) => holder.deleteBlock?.(args),
    };
  },
}));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import NotionRouter from './NotionRouter';
import ErrorHandler from './middleware/ErrorHandler';
import hashToken from '../lib/misc/hashToken';

const BLOCK_ID = '0f3b7e2a-4c1d-4e8f-9a6b-5c4d3e2f1a0b';
const AUTH_REQUIRED = { message: 'Authentication required' };
const PASS_SESSION_ID = 'cs_test_signed_out_pass';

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
    t.boolean('email_verified');
    t.boolean('patreon');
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
  await db.schema.createTable('anonymous_passes', (t) => {
    t.increments('id').primary();
    t.text('stripe_session_id').notNullable();
    t.text('kind').notNullable();
    t.timestamp('expires_at').notNullable();
    t.text('payment_intent_id');
    t.integer('claimed_by_user_id');
    t.text('buyer_email_hash');
    t.timestamp('activated_at');
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token');
    t.string('token_type');
    t.string('bot_id');
    t.string('workspace_name');
    t.string('workspace_icon');
    t.string('workspace_id');
    t.text('notion_owner');
    t.timestamp('invalidated_at');
    t.timestamp('reconnect_email_sent_at');
  });
  return db;
}

let server: http.Server;
let base: string;

async function signedInUser(email: string, paying: boolean) {
  const [id] = await holder.db!('users').insert({
    name: email,
    email,
    email_verified: true,
    patreon: false,
  });
  if (paying) {
    await holder.db!('subscriptions').insert({
      email,
      linked_email: email,
      active: true,
    });
  }
  const token = jwt.sign({ userId: id }, process.env.SECRET as string, {
    jwtid: crypto.randomUUID(),
  });
  await holder.db!('access_tokens').insert({ owner: id, token });
  await holder.db!('notion_tokens').insert({
    owner: id,
    token: hashToken('notion-secret'),
  });
  return { cookie: `token=${token}` };
}

async function signedOutPassHolder() {
  await holder.db!('anonymous_passes').insert({
    stripe_session_id: PASS_SESSION_ID,
    kind: '24h',
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    payment_intent_id: 'pi_signed_out_pass',
    activated_at: new Date(),
  });
  return { 'x-pass-token': PASS_SESSION_ID };
}

const send = (
  method: 'DELETE' | 'GET',
  path: string,
  headers: Record<string, string> = {}
) => fetch(`${base}${path}`, { method, headers, redirect: 'manual' });

const deleteBlock = (headers?: Record<string, string>) =>
  send('DELETE', `/api/notion/block/${BLOCK_ID}`, headers);

const renderBlock = (id: string, headers?: Record<string, string>) =>
  send('GET', `/api/notion/render-block/${id}`, headers);

beforeEach(async () => {
  vi.stubEnv('SECRET', 'router-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'router-test-hashing-secret');
  vi.stubEnv('STRIPE_KEY', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  holder.deleteBlock = vi.fn().mockResolvedValue({ id: BLOCK_ID });
  holder.db = await makeDatabase();

  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use(NotionRouter());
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('paid Notion block routes need an account', () => {
  it.each([
    ['DELETE /api/notion/block/:id', () => deleteBlock()],
    ['GET /api/notion/render-block/:id', () => renderBlock(BLOCK_ID)],
  ])('answers 401 to a signed-out request on %s', async (_route, call) => {
    const response = await call();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(AUTH_REQUIRED);
    expect(holder.deleteBlock).not.toHaveBeenCalled();
  });

  it.each([
    ['DELETE /api/notion/block/:id', deleteBlock],
    [
      'GET /api/notion/render-block/:id',
      (headers?: Record<string, string>) => renderBlock(BLOCK_ID, headers),
    ],
  ])('answers 401 to a signed-out pass holder on %s', async (_route, call) => {
    const passHeaders = await signedOutPassHolder();

    const response = await call(passHeaders);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(AUTH_REQUIRED);
    expect(holder.deleteBlock).not.toHaveBeenCalled();
  });

  it.each([
    ['DELETE /api/notion/block/:id', deleteBlock],
    [
      'GET /api/notion/render-block/:id',
      (headers?: Record<string, string>) => renderBlock(BLOCK_ID, headers),
    ],
  ])('still sends a signed-in free user to pricing on %s', async (_r, call) => {
    const free = await signedInUser('free@example.com', false);

    const response = await call({ cookie: free.cookie });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/pricing');
    expect(holder.deleteBlock).not.toHaveBeenCalled();
  });

  it('still deletes the block for a signed-in paying user', async () => {
    const paying = await signedInUser('paying@example.com', true);

    const response = await deleteBlock({ cookie: paying.cookie });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: BLOCK_ID });
    expect(holder.deleteBlock).toHaveBeenCalledWith({ block_id: BLOCK_ID });
  });

  it('still lets a signed-in paying user through to render-block', async () => {
    const paying = await signedInUser('paying@example.com', true);

    const response = await renderBlock('not-a-uuid', { cookie: paying.cookie });

    expect(response.status).toBe(400);
  });
});
