import crypto from 'node:crypto';
import knex, { type Knex } from 'knex';
import { vi, type Mock } from 'vitest';
import type { Request, Response } from 'express';

import NotionController from './NotionController';
import { NotionService } from '../services/NotionService/NotionService';
import NotionRepository from '../data_layer/NotionRespository';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import unHashToken from '../lib/misc/unHashToken';
import { createNativeNotionConnect } from '../usecases/notion/createNativeNotionConnect';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const ALICE = 7;
const MALLORY = 13;
const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';
const DEEP_LINK = 'twoanki://x-callback-url/notion-connected';
const STARTED_AT = new Date('2026-12-13T10:00:00Z');
const ATTEMPTS = 'notion_native_connect_attempts';

type FakeRes = Response & {
  redirect: Mock;
  status: Mock;
  json: Mock;
  send: Mock;
  clearCookie: Mock;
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
let clock: Date;

const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

const notionTokenExchanges = () =>
  (instrumentedAxios.post as Mock).mock.calls.filter(
    ([, url]) => url === NOTION_TOKEN_URL
  );

const notionAnswersWith = (accessToken: string, workspace: string) => {
  (instrumentedAxios.post as Mock).mockResolvedValue({
    data: { access_token: accessToken, workspace_name: workspace },
  });
};

async function savedConnection(owner: number) {
  const row = await database('notion_tokens').where({ owner }).first();
  return row == null
    ? null
    : { token: unHashToken(row.token), workspace: row.workspace_name };
}

const attemptRows = () => database(ATTEMPTS).select('*');

async function askForLink(owner: number | null, query: object) {
  const res = fakeRes(owner);
  await controller.getNotionLink(fakeReq({ client: 'native', ...query }), res);
  return res;
}

async function startConnect(owner: number, challenge: string) {
  const res = await askForLink(owner, { challenge });
  const { link } = res.send.mock.calls[0][0] as { link: string };
  const state = new URL(link).searchParams.get('state') as string;
  return { link, state };
}

async function notionCallback(
  query: Record<string, unknown>,
  browserOwner: number | null = null
) {
  const res = fakeRes(browserOwner);
  await controller.connect(fakeReq(query), res);
  const location = res.redirect.mock.calls[0][0] as string;
  const handoff = new URL(location).searchParams.get('handoff');
  return { res, location, handoff };
}

async function complete(owner: number, body: Record<string, unknown>) {
  const res = fakeRes(owner);
  await controller.completeNativeConnect(fakeReq({}, body), res);
  return {
    status: res.status.mock.calls[0][0] as number,
    body: res.json.mock.calls[0][0] as Record<string, unknown>,
  };
}

async function approvedConnect(owner: number, challenge: string) {
  const { state } = await startConnect(owner, challenge);
  const { handoff } = await notionCallback({ code: 'auth-code', state });
  return { state, handoff: handoff as string };
}

const REFUSED = {
  status: 400,
  body: expect.objectContaining({ code: 'invalid_handoff' }),
};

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
  notionAnswersWith('notion-token', 'Workspace');

  clock = STARTED_AT;
  database = await createDatabase();
  const repository = new NotionRepository(database);
  const service = new NotionService(repository);
  controller = new NotionController(
    service,
    repository,
    undefined,
    undefined,
    createNativeNotionConnect(database, service, () => clock)
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('asking for the link from the app', () => {
  it('hands an app that sends a challenge the Notion authorize URL with a one-time native state', async () => {
    const { challenge } = appInstall('alice');

    const res = await askForLink(ALICE, { challenge });

    expect(res.status).toHaveBeenCalledWith(200);
    const sent = res.send.mock.calls[0][0] as { link: string };
    expect(sent).toMatchObject({ isConnected: false, workspace: null });
    const url = new URL(sent.link);
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://api.notion.com/v1/oauth/authorize'
    );
    expect(url.searchParams.get('client_id')).toBe('client-abc');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://2anki.net/api/notion/connect'
    );
    expect(url.searchParams.get('state')).toMatch(/^native:[A-Za-z0-9_-]{43}$/);
  });

  it('stores the attempt for the caller with a ten-minute expiry and only a hash of the state', async () => {
    const { challenge } = appInstall('alice');

    const { state } = await startConnect(ALICE, challenge);

    const rows = await attemptRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      owner: ALICE,
      challenge,
      state_used_at: null,
      handoff_hash: null,
      pending_grant: null,
    });
    expect(new Date(rows[0].expires_at).getTime()).toBe(
      STARTED_AT.getTime() + 10 * 60 * 1000
    );
    const secret = state.slice('native:'.length);
    expect(JSON.stringify(rows[0])).not.toContain(secret);
  });

  it('gives every request its own state', async () => {
    const { challenge } = appInstall('alice');

    const first = await startConnect(ALICE, challenge);
    const second = await startConnect(ALICE, challenge);

    expect(second.state).not.toBe(first.state);
  });

  it.each([
    ['no challenge, as every shipped build does', {}],
    ['a challenge that is too short', { challenge: 'abc' }],
    [
      'a challenge with characters outside base64url',
      { challenge: `${'a'.repeat(42)}=` },
    ],
    ['a challenge that is too long', { challenge: 'a'.repeat(44) }],
    ['a challenge sent twice', { challenge: ['a'.repeat(43), 'b'.repeat(43)] }],
  ])(
    'keeps the web page link and stores nothing for %s',
    async (_case, query) => {
      const res = await askForLink(ALICE, query);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith({
        link: 'https://2anki.net/notion',
        isConnected: false,
        workspace: null,
      });
      expect(await attemptRows()).toHaveLength(0);
    }
  );

  it('asks a signed-out app to sign in even when it sends a challenge', async () => {
    const { challenge } = appInstall('alice');

    const res = await askForLink(null, { challenge });

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'auth_required_for_native' })
    );
    expect(await attemptRows()).toHaveLength(0);
  });

  it('leaves the web caller on the cookie-bound start link when it sends a challenge', async () => {
    const { challenge } = appInstall('alice');
    const res = fakeRes(ALICE);

    await controller.getNotionLink(fakeReq({ challenge }), res);

    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({
        link: 'https://2anki.net/api/notion/connect/init',
      })
    );
    expect(await attemptRows()).toHaveLength(0);
  });

  it('reports an existing connection alongside the authorize link', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);
    await complete(ALICE, { handoff, verifier: alice.verifier });

    const res = await askForLink(ALICE, { challenge: alice.challenge });

    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({ isConnected: true, workspace: 'Workspace' })
    );
  });

  it('clears expired attempts when a new connect starts', async () => {
    const { challenge } = appInstall('alice');
    const mallory = appInstall('mallory');
    await startConnect(MALLORY, mallory.challenge);
    advance(10 * 60 * 1000);

    await startConnect(ALICE, challenge);

    const rows = await attemptRows();
    expect(rows.map((row) => row.owner)).toEqual([ALICE]);
  });

  it('keeps the five newest open attempts per account and drops the oldest', async () => {
    const { challenge } = appInstall('alice');
    const states: string[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      states.push((await startConnect(ALICE, challenge)).state);
    }

    const oldest = await notionCallback({
      code: 'auth-code',
      state: states[0],
    });
    const newest = await notionCallback({
      code: 'auth-code',
      state: states[5],
    });

    expect(await attemptRows()).toHaveLength(5);
    expect(oldest.location).toBe(`${DEEP_LINK}?error=invalid_state`);
    expect(newest.handoff).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('the Notion callback for a connect started in the app', () => {
  it.each([
    ['a signed-out browser', null],
    ['a browser signed in as the account that started', ALICE],
    ['a browser signed in as another account', MALLORY],
  ])(
    'holds the grant pending and hands %s a one-time handoff, saving to no account',
    async (_case, browserOwner) => {
      const { challenge } = appInstall('alice');
      const { state } = await startConnect(ALICE, challenge);

      const { res, location, handoff } = await notionCallback(
        { code: 'auth-code', state },
        browserOwner
      );

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(location).toBe(`${DEEP_LINK}?handoff=${handoff}`);
      expect(handoff).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(notionTokenExchanges()).toHaveLength(1);
      expect(await database('notion_tokens').select('*')).toEqual([]);
    }
  );

  it('keeps the pending grant encrypted and stores only a hash of the handoff', async () => {
    const { challenge } = appInstall('alice');

    const { handoff } = await approvedConnect(ALICE, challenge);

    const [row] = await attemptRows();
    expect(row.pending_grant).not.toContain('notion-token');
    expect(JSON.parse(unHashToken(row.pending_grant))).toMatchObject({
      access_token: 'notion-token',
    });
    expect(JSON.stringify(row)).not.toContain(handoff);
    expect(row.handoff_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the handoff five minutes from the callback', async () => {
    const { challenge } = appInstall('alice');
    const { state } = await startConnect(ALICE, challenge);
    advance(9 * 60 * 1000);

    await notionCallback({ code: 'auth-code', state });

    const [row] = await attemptRows();
    expect(new Date(row.expires_at).getTime()).toBe(
      clock.getTime() + 5 * 60 * 1000
    );
  });

  it('refuses a state that was already used, exchanging no second code', async () => {
    const { challenge } = appInstall('alice');
    const { state } = await approvedConnect(ALICE, challenge);

    const replay = await notionCallback({ code: 'second-code', state });

    expect(replay.location).toBe(`${DEEP_LINK}?error=invalid_state`);
    expect(notionTokenExchanges()).toHaveLength(1);
  });

  it('refuses a state after its ten minutes', async () => {
    const { challenge } = appInstall('alice');
    const { state } = await startConnect(ALICE, challenge);
    advance(10 * 60 * 1000);

    const { location } = await notionCallback({ code: 'auth-code', state });

    expect(location).toBe(`${DEEP_LINK}?error=invalid_state`);
    expect(notionTokenExchanges()).toHaveLength(0);
  });

  it.each([
    ['a state nobody was issued', `native:${'x'.repeat(43)}`],
    ['a bare native state', 'native'],
    ['an empty native state', 'native:'],
    [
      'a state signed the way builds before the switch-off did',
      'native:7:1765533600000:0f0f',
    ],
  ])('refuses %s without exchanging the code', async (_case, state) => {
    const { challenge } = appInstall('alice');
    await startConnect(ALICE, challenge);

    const { location } = await notionCallback(
      { code: 'auth-code', state },
      ALICE
    );

    expect(location).toBe(`${DEEP_LINK}?error=invalid_state`);
    expect(notionTokenExchanges()).toHaveLength(0);
    expect(await database('notion_tokens').select('*')).toEqual([]);
  });

  it('reports a failed exchange to the app and leaves nothing to complete', async () => {
    const { challenge } = appInstall('alice');
    const { state } = await startConnect(ALICE, challenge);
    (instrumentedAxios.post as Mock).mockRejectedValue(new Error('boom'));

    const { location } = await notionCallback({ code: 'auth-code', state });

    expect(location).toBe(`${DEEP_LINK}?error=connect_failed`);
    expect(await attemptRows()).toHaveLength(0);
  });

  it('returns a declined consent to the app instead of the web page', async () => {
    const { challenge } = appInstall('alice');
    const { state } = await startConnect(ALICE, challenge);

    const { location } = await notionCallback({
      error: 'access_denied',
      state,
    });

    expect(location).toBe(`${DEEP_LINK}?error=access_denied`);
    expect(notionTokenExchanges()).toHaveLength(0);
  });
});

describe('completing the connect from the app', () => {
  it('saves the workspace to the account that started, once it presents the handoff and its verifier', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);

    const result = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(result).toEqual({
      status: 200,
      body: { isConnected: true, workspace: 'Workspace' },
    });
    expect(await savedConnection(ALICE)).toEqual({
      token: 'notion-token',
      workspace: 'Workspace',
    });
    expect(await attemptRows()).toHaveLength(0);
  });

  it('refuses a handoff that was already completed', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);
    await complete(ALICE, { handoff, verifier: alice.verifier });
    await database('notion_tokens').del();

    const replay = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(replay).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
  });

  it('refuses a handoff after its five minutes and discards the pending grant', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);
    advance(5 * 60 * 1000);

    const result = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(result).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
    expect(await attemptRows()).toHaveLength(0);
  });

  it('never saves a workspace a victim approved from a link the attacker started', async () => {
    const mallory = appInstall('mallory');
    const alice = appInstall('alice');
    await startConnect(ALICE, alice.challenge);
    const attackerLink = await startConnect(MALLORY, mallory.challenge);
    notionAnswersWith('alice-notion-token', 'Alice workspace');
    const onAlicesDevice = await notionCallback(
      { code: 'alice-code', state: attackerLink.state },
      ALICE
    );

    const aliceApp = await complete(ALICE, {
      handoff: onAlicesDevice.handoff,
      verifier: alice.verifier,
    });
    const attackerLater = await complete(MALLORY, {
      handoff: onAlicesDevice.handoff,
      verifier: mallory.verifier,
    });

    expect(aliceApp).toEqual(REFUSED);
    expect(attackerLater).toEqual(REFUSED);
    expect(await savedConnection(MALLORY)).toBeNull();
    expect(await savedConnection(ALICE)).toBeNull();
    expect(await database(ATTEMPTS).whereNotNull('pending_grant')).toEqual([]);
  });

  it('never saves an attacker workspace on a victim who opens the attacker handoff link', async () => {
    const mallory = appInstall('mallory');
    const alice = appInstall('alice');
    await startConnect(ALICE, alice.challenge);
    notionAnswersWith('mallory-notion-token', 'Mallory workspace');
    const attacker = await approvedConnect(MALLORY, mallory.challenge);

    const aliceApp = await complete(ALICE, {
      handoff: attacker.handoff,
      verifier: alice.verifier,
    });

    expect(aliceApp).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
  });

  it('refuses another account even when it holds both the handoff and the verifier, and burns the attempt', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);

    const thief = await complete(MALLORY, {
      handoff,
      verifier: alice.verifier,
    });
    const owner = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(thief).toEqual(REFUSED);
    expect(owner).toEqual(REFUSED);
    expect(await savedConnection(MALLORY)).toBeNull();
    expect(await savedConnection(ALICE)).toBeNull();
  });

  it('refuses the right account with the wrong verifier and still completes with the right one', async () => {
    const alice = appInstall('alice');
    const other = appInstall('another-install');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);

    const wrong = await complete(ALICE, { handoff, verifier: other.verifier });
    const right = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(wrong).toEqual(REFUSED);
    expect(right.status).toBe(200);
    expect(await savedConnection(ALICE)).toMatchObject({
      token: 'notion-token',
    });
  });

  it('burns the attempt after three wrong verifiers', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);
    for (let attempt = 0; attempt < 3; attempt++) {
      await complete(ALICE, { handoff, verifier: `wrong-${attempt}` });
    }

    const result = await complete(ALICE, { handoff, verifier: alice.verifier });

    expect(result).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
    expect(await attemptRows()).toHaveLength(0);
  });

  it('answers every refusal with the same body', async () => {
    const alice = appInstall('alice');
    const { handoff } = await approvedConnect(ALICE, alice.challenge);

    const unknown = await complete(ALICE, {
      handoff: 'u'.repeat(43),
      verifier: alice.verifier,
    });
    const wrongVerifier = await complete(ALICE, { handoff, verifier: 'wrong' });
    const wrongOwner = await complete(MALLORY, {
      handoff,
      verifier: alice.verifier,
    });

    expect(wrongVerifier).toEqual(unknown);
    expect(wrongOwner).toEqual(unknown);
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('invalid_handoff');
    expect(typeof unknown.body.message).toBe('string');
  });

  it.each([
    ['no body fields', {}],
    [
      'a handoff that is not a string',
      { handoff: { $ne: null }, verifier: 'v' },
    ],
    ['a missing verifier', { handoff: 'h'.repeat(43) }],
    ['an empty verifier', { handoff: 'h'.repeat(43), verifier: '' }],
    [
      'a verifier past the length cap',
      { handoff: 'h'.repeat(43), verifier: 'v'.repeat(513) },
    ],
  ])('refuses %s', async (_case, body) => {
    const alice = appInstall('alice');
    await approvedConnect(ALICE, alice.challenge);

    const result = await complete(ALICE, body);

    expect(result).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
  });

  it('refuses the state in place of the handoff after the callback', async () => {
    const alice = appInstall('alice');
    const { state } = await approvedConnect(ALICE, alice.challenge);

    const result = await complete(ALICE, {
      handoff: state.slice('native:'.length),
      verifier: alice.verifier,
    });

    expect(result).toEqual(REFUSED);
    expect(await savedConnection(ALICE)).toBeNull();
  });

  it('refuses a state that has not been through the callback', async () => {
    const alice = appInstall('alice');
    const { state } = await startConnect(ALICE, alice.challenge);

    const result = await complete(ALICE, {
      handoff: state.slice('native:'.length),
      verifier: alice.verifier,
    });

    expect(result).toEqual(REFUSED);
    expect(notionTokenExchanges()).toHaveLength(0);
  });

  it('replaces an earlier connection and clears its dead-token flag, as the web connect does', async () => {
    const alice = appInstall('alice');
    await database('notion_tokens').insert({
      owner: ALICE,
      token: 'old',
      workspace_name: 'Old workspace',
      invalidated_at: STARTED_AT,
    });
    const { handoff } = await approvedConnect(ALICE, alice.challenge);

    await complete(ALICE, { handoff, verifier: alice.verifier });

    const row = await database('notion_tokens').where({ owner: ALICE }).first();
    expect(row).toMatchObject({
      workspace_name: 'Workspace',
      invalidated_at: null,
    });
    expect(unHashToken(row.token)).toBe('notion-token');
  });

  it('keeps secrets out of the logs across a whole connect', async () => {
    const alice = appInstall('alice');
    const { state, handoff } = await approvedConnect(ALICE, alice.challenge);
    await complete(ALICE, { handoff, verifier: 'wrong' });
    await complete(ALICE, { handoff, verifier: alice.verifier });

    const logged = JSON.stringify(
      [console.info, console.warn, console.error, console.debug].flatMap(
        (log) => (log as Mock).mock.calls
      )
    );
    expect(logged).toContain('native connect completed');
    for (const secret of [
      state.slice('native:'.length),
      handoff,
      alice.verifier,
      alice.challenge,
      'notion-token',
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});
