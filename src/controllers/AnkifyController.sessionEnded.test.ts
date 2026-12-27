import { vi } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import knex, { type Knex } from 'knex';

import AnkifyController from './AnkifyController';
import ErrorHandler from '../routes/middleware/ErrorHandler';
import hmacToken from '../lib/misc/hmacToken';
import UsersRepository from '../data_layer/UsersRepository';
import TokenRepository from '../data_layer/TokenRepository';
import { AnkifyClientsRepository } from '../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySessionTokensRepository } from '../data_layer/ankify/AnkifySessionTokensRepository';
import AuthenticationService from '../services/AuthenticationService';
import { RacService } from '../services/ankify/RacService';
import ProvisionAnkifyClientUseCase from '../usecases/ankify/ProvisionAnkifyClientUseCase';
import RespinAnkifyClientUseCase from '../usecases/ankify/RespinAnkifyClientUseCase';
import ReissueAnkifySessionUrlUseCase from '../usecases/ankify/ReissueAnkifySessionUrlUseCase';
import { makeContainer, makeDocker } from '../test/fakes/ankifyRac';

const PROVISION_INDEX = 0;
const RESPIN_INDEX = 4;
const REISSUE_INDEX = 21;
const CONTROLLER_ARITY = 35;
const RESET_TOKEN = 'live-reset-token';

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('email');
    t.string('password');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.text('token');
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.integer('owner');
    t.timestamp('used_at').nullable();
  });
  for (const [table, ownerColumn, closedColumn] of [
    ['mcp_access_tokens', 'user_id', 'revoked_at'],
    ['mcp_refresh_tokens', 'user_id', 'revoked_at'],
    ['mcp_authorization_codes', 'user_id', 'consumed_at'],
    ['email_change_tokens', 'user_id', 'consumed_at'],
    ['api_keys', 'user_id', 'revoked_at'],
  ]) {
    await db.schema.createTable(table, (t) => {
      t.increments('id');
      t.integer(ownerColumn);
      t.timestamp(closedColumn);
    });
  }
  await db.schema.createTable('ankify_clients', (t) => {
    t.increments('id');
    t.integer('owner');
    t.string('container_id').unique();
    t.string('container_name');
    t.integer('anki_port');
    t.integer('vnc_port');
    t.integer('novnc_port');
    t.string('anki_connect_api_key');
    t.string('status').defaultTo('active');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_active_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('ankify_session_tokens', (t) => {
    t.increments('id');
    t.integer('ankify_client_id');
    t.integer('owner');
    t.string('token_hash', 64).unique();
    t.timestamp('expires_at');
    t.timestamp('last_used_at');
    t.timestamp('revoked_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  return db;
}

function buildController(db: Knex): AnkifyController {
  const docker = makeDocker(
    {},
    makeContainer(`container-${crypto.randomUUID()}`)
  );
  const rac = new RacService(
    new AnkifyClientsRepository(db),
    docker,
    new AnkifySessionTokensRepository(db)
  );
  const stubs: unknown[] = Array.from({ length: CONTROLLER_ARITY }, () => ({}));
  stubs[PROVISION_INDEX] = new ProvisionAnkifyClientUseCase(rac);
  stubs[RESPIN_INDEX] = new RespinAnkifyClientUseCase(rac);
  stubs[REISSUE_INDEX] = new ReissueAnkifySessionUrlUseCase(rac);
  return new AnkifyController(
    ...(stubs as ConstructorParameters<typeof AnkifyController>)
  );
}

describe('minting an Ankify session link against the sign-in session', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;
  let owner: number;
  let clientId: number;
  let session: string;

  const post = (path: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { cookie: `token=${session}` },
    });

  const liveLinks = async () =>
    db('ankify_session_tokens').where({ owner }).whereNull('revoked_at');

  beforeEach(async () => {
    vi.stubEnv('THE_HASHING_SECRET', 'session-ended-hashing-secret');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    db = await makeDatabase();
    [owner] = await db('users').insert({
      email: 'learner@example.com',
      password: 'hash',
      reset_token: hmacToken(RESET_TOKEN),
      reset_token_expires_at: db.raw("datetime('now', '+1 day')"),
    });
    session = `session-${crypto.randomUUID()}`;
    await db('access_tokens').insert({ token: session, owner });
    [clientId] = await db('ankify_clients').insert({
      owner,
      container_id: `container-existing-${crypto.randomUUID()}`,
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
    });

    const controller = buildController(db);
    const app = express();
    app.use(cookieParser());
    app.use((_req, res, next) => {
      res.locals.owner = owner;
      next();
    });
    app.post('/api/ankify/clients', (req, res) =>
      controller.provision(req, res)
    );
    app.post('/api/ankify/clients/respin', (req, res) =>
      controller.respin(req, res)
    );
    app.post('/api/ankify/clients/:id/reissue-session', (req, res) =>
      controller.reissueSessionUrl(req, res)
    );
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        void ErrorHandler(res, req, err);
      }
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.destroy();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const endEveryAccess = () =>
    new AuthenticationService(
      new TokenRepository(db),
      new UsersRepository(db)
    ).logOutEverywhere(owner);

  const resetPassword = () =>
    new UsersRepository(db).resetPasswordEndingAccess('new-hash', RESET_TOKEN);

  it('mints a session link for a signed-in owner as before', async () => {
    const res = await post(`/api/ankify/clients/${clientId}/reissue-session`);
    const body = (await res.json()) as { session_url: string | null };

    expect(res.status).toBe(200);
    expect(body.session_url).toEqual(expect.stringContaining('token='));
    expect(await liveLinks()).toHaveLength(1);
  });

  it('a link minted before Log out everywhere is revoked by it', async () => {
    await post(`/api/ankify/clients/${clientId}/reissue-session`);

    await endEveryAccess();

    expect(await liveLinks()).toEqual([]);
  });

  it('refuses a link from a session that Log out everywhere ended', async () => {
    await endEveryAccess();

    const res = await post(`/api/ankify/clients/${clientId}/reissue-session`);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      code: 'session_ended',
      message: 'Your session ended. Sign in again to open Anki.',
    });
    expect(await db('ankify_session_tokens').where({ owner })).toEqual([]);
  });

  it('refuses a link from a session that a password reset ended', async () => {
    expect(await resetPassword()).toBe(1);

    const res = await post(`/api/ankify/clients/${clientId}/reissue-session`);

    expect(res.status).toBe(401);
    expect(await db('ankify_session_tokens').where({ owner })).toEqual([]);
  });

  it('refuses a session that belongs to another owner', async () => {
    const [other] = await db('users').insert({ email: 'other@example.com' });
    await db('access_tokens')
      .where({ token: session })
      .update({ owner: other });

    const res = await post(`/api/ankify/clients/${clientId}/reissue-session`);

    expect(res.status).toBe(401);
    expect(await db('ankify_session_tokens').where({ owner })).toEqual([]);
  });

  it('answers a respin from an ended session with 401 and no link', async () => {
    await endEveryAccess();

    const res = await post('/api/ankify/clients/respin');

    expect(res.status).toBe(401);
    expect(await db('ankify_session_tokens').where({ owner })).toEqual([]);
  });

  it('answers a first provision from an ended session with 401, not 500', async () => {
    await db('ankify_clients').where({ id: clientId }).del();
    await endEveryAccess();

    const res = await post('/api/ankify/clients');

    expect(res.status).toBe(401);
    expect(await db('ankify_session_tokens').where({ owner })).toEqual([]);
  });
});
