import crypto from 'node:crypto';
import knex, { type Knex } from 'knex';
import { vi, type Mock } from 'vitest';
import type { Request, Response } from 'express';

import NotionController from './NotionController';
import { NotionService } from '../services/NotionService/NotionService';
import NotionRepository from '../data_layer/NotionRespository';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import { createNativeNotionConnect } from '../usecases/notion/createNativeNotionConnect';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const ALICE = 7;
const STARTED_AT = new Date('2026-12-13T10:00:00Z');
const ATTEMPTS = 'notion_native_connect_attempts';

type FakeRes = Response & {
  redirect: Mock;
  status: Mock;
  json: Mock;
  send: Mock;
};

function fakeRes(owner: number | null): FakeRes {
  const res = {
    locals: owner == null ? {} : { owner },
    redirect: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
    send: vi.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res as unknown as FakeRes;
}

function fakeReq(
  query: Record<string, unknown>,
  body: Record<string, unknown> = {}
): Request {
  return { query, body, cookies: {} } as unknown as Request;
}

function appInstall(seed: string) {
  const verifier = `${seed}-verifier-kept-on-the-device`;
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
  return { verifier, challenge };
}

async function createDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token').notNullable();
    t.string('token_type').nullable();
    t.string('bot_id').nullable();
    t.string('workspace_name').nullable();
    t.string('workspace_icon').nullable();
    t.string('workspace_id').nullable();
    t.text('notion_owner').nullable();
    t.timestamp('invalidated_at').nullable();
    t.timestamp('reconnect_email_sent_at').nullable();
  });
  await database.schema.createTable('ankify_notion_subscriptions', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.boolean('enabled').notNullable();
    t.string('last_error').nullable();
    t.timestamp('updated_at').nullable();
  });
  await database.schema.createTable(ATTEMPTS, (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.string('state_hash', 64).notNullable().unique();
    t.string('challenge', 43).notNullable();
    t.timestamp('state_used_at').nullable();
    t.string('handoff_hash', 64).nullable().unique();
    t.text('pending_grant').nullable();
    t.integer('failed_completions').notNullable().defaultTo(0);
    t.timestamp('expires_at').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(database.fn.now());
  });
  return database;
}

let database: Knex;
let controller: NotionController;

async function approvedConnect(owner: number, challenge: string) {
  const linkRes = fakeRes(owner);
  await controller.getNotionLink(
    fakeReq({ client: 'native', challenge }),
    linkRes
  );
  const { link } = linkRes.send.mock.calls[0][0] as { link: string };
  const state = new URL(link).searchParams.get('state') as string;
  const callbackRes = fakeRes(null);
  await controller.connect(fakeReq({ code: 'auth-code', state }), callbackRes);
  const location = callbackRes.redirect.mock.calls[0][0] as string;
  return new URL(location).searchParams.get('handoff') as string;
}

beforeEach(async () => {
  vi.stubEnv('NOTION_CLIENT_ID', 'client-abc');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'secret-xyz');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  vi.stubEnv('THE_HASHING_SECRET', 'test-hashing-secret');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  (instrumentedAxios.post as Mock).mockReset();
  (instrumentedAxios.post as Mock).mockResolvedValue({
    data: { access_token: 'notion-token', workspace_name: 'Workspace' },
  });

  database = await createDatabase();
  const repository = new NotionRepository(database);
  const service = new NotionService(repository);
  controller = new NotionController(
    service,
    repository,
    undefined,
    undefined,
    createNativeNotionConnect(database, service, () => STARTED_AT)
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('completing a native connect whose pending grant cannot be read', () => {
  it('passes the error on, saves no workspace and leaves no attempt to retry', async () => {
    const alice = appInstall('alice');
    const handoff = await approvedConnect(ALICE, alice.challenge);
    await database(ATTEMPTS).update({ pending_grant: 'not-a-sealed-grant' });
    const res = fakeRes(ALICE);

    await expect(
      controller.completeNativeConnect(
        fakeReq({}, { handoff, verifier: alice.verifier }),
        res
      )
    ).rejects.toThrow('Pending Notion grant could not be read');

    expect(res.status).not.toHaveBeenCalled();
    expect(await database('notion_tokens').where({ owner: ALICE })).toEqual([]);
    expect(await database(ATTEMPTS).select('*')).toEqual([]);
  });
});
