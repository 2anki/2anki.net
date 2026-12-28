import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendDeletionCode: null as Mock | null,
  sendDeletedNotice: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendAccountDeletionCodeEmail: (...args: unknown[]) =>
      holder.sendDeletionCode?.(...args),
    sendAccountDeletedNoticeEmail: (...args: unknown[]) =>
      holder.sendDeletedNotice?.(...args),
    isRecipientSuppressed: async () => false,
  })),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import AuthenticationService from '../services/AuthenticationService';
import { magicLinkBindingFor } from '../lib/auth/magicLinkBinding';
import {
  GOOGLE_STATE_COOKIE,
  MICROSOFT_STATE_COOKIE,
  NOTION_LOGIN_STATE_PREFIX,
  NOTION_STATE_COOKIE,
} from '../lib/auth/oauthState';
import hmacToken from '../lib/misc/hmacToken';
import { EmailSendError } from '../services/EmailService/sendMail';
import UsersService from '../services/UsersService';
import { SubscriptionService } from '../services/SubscriptionService';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import { answerDummyPasswordComparesInstantly } from '../test/fastDummyPasswordCompare';
import { retiredPassword } from '../lib/User/retiredPassword';
import { MARKED_SESSIONS_MIGRATION } from '../usecases/users/CheckAccountDeletionProofUseCase';

const SECRET = 'delete-account-proof-secret';
const RIGHT_PW = 'correct-horse-battery';
const WRONG_PW = 'not-the-password';
const HOME_IP = '198.51.100.20';
const ATTACKER_IP = '203.0.113.7';
const APP_URLSESSION_AGENT = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';
const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
};
const APP_HEADERS = {
  'user-agent': APP_URLSESSION_AGENT,
  origin: 'https://2anki.net',
};
const APP_WEB_SHEET_HEADERS = {
  'user-agent': '2anki-iOS-App/1.0 (WKWebView)',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
};
const APP_DELETE_HEADERS = {
  'user-agent': '2anki/17 CFNetwork/1568.100.1 Darwin/24.0.0',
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
    t.boolean('email_verified').defaultTo(true);
    t.boolean('patreon').defaultTo(false);
    t.string('stripe_customer_id');
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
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
    t.string('refresh_token');
    t.unique(['provider', 'subject']);
  });
  await db.schema.createTable('account_deletion_codes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('code_hash');
    t.timestamp('expires_at');
    t.timestamp('used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.string('token', 128).unique();
    t.integer('owner');
    t.string('purpose', 20);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('expires_at');
    t.timestamp('used_at').nullable();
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
  await db.schema.createTable('deleted_user_usage', (t) => {
    t.string('email_sha256').primary();
  });
  await createPasswordAttemptsTable(db);
  await db.schema.createTable('knex_migrations', (t) => {
    t.increments('id');
    t.string('name');
    t.integer('batch');
    t.timestamp('migration_time');
  });
  await db('knex_migrations').insert({
    name: MARKED_SESSIONS_MIGRATION,
    batch: 1,
    migration_time: MARKED_SESSIONS_SINCE,
  });
  return db;
}

interface Account {
  id: number;
  email: string;
}

async function addAccount(
  email: string,
  password = bcrypt.hashSync(RIGHT_PW, 4)
): Promise<Account> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    password,
  });
  return { id, email };
}

async function sessionFor(
  account: Account,
  claims: Record<string, unknown>
): Promise<string> {
  const token = jwt.sign({ userId: account.id, ...claims }, SECRET, {
    expiresIn: '30d',
  });
  await holder.db!('access_tokens').insert({ token, owner: account.id });
  return `token=${token}`;
}

const MARKED_SESSIONS_SINCE = new Date('2026-12-28T08:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const secondsOf = (date: Date) => Math.floor(date.getTime() / 1000);

const webSession = (account: Account) => sessionFor(account, { client: 'web' });
const appSession = (account: Account) => sessionFor(account, { client: 'app' });
const sessionFromBeforeTheMark = (account: Account) =>
  sessionFor(account, {
    iat: secondsOf(new Date('2026-12-20T00:00:00Z')),
  });
const unmarkedSessionIssuedAt = (account: Account, issuedAt: Date) =>
  sessionFor(account, { iat: secondsOf(issuedAt) });

let server: http.Server;
let base: string;
let deleteUser: Mock;
let cancelUserSubscriptions: Mock;
let hasPlanOutOfReach: Mock;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T09:00:00Z'));
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'delete-account-proof-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  answerDummyPasswordComparesInstantly();
  holder.sendDeletionCode = vi.fn().mockResolvedValue(undefined);
  holder.sendDeletedNotice = vi.fn().mockResolvedValue(undefined);
  deleteUser = vi
    .spyOn(UsersService.prototype, 'deleteUser')
    .mockResolvedValue(undefined as never) as unknown as Mock;
  cancelUserSubscriptions = vi
    .spyOn(SubscriptionService, 'cancelUserSubscriptions')
    .mockResolvedValue(undefined as never) as unknown as Mock;
  hasPlanOutOfReach = vi
    .spyOn(SubscriptionService, 'hasPlanOutOfReach')
    .mockResolvedValue(false) as unknown as Mock;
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

interface PlainResponse {
  status: number;
  json: () => Promise<unknown>;
}

function postWithoutFetchMetadata(
  path: string,
  headers: Record<string, string>,
  body: string | undefined
): Promise<PlainResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${base}${path}`,
      { method: 'POST', headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: response.statusCode ?? 0,
            json: async () => JSON.parse(text),
          });
        });
      }
    );
    request.on('error', reject);
    request.end(body);
  });
}

function deleteAccount(
  cookie: string,
  body: Record<string, unknown> | null,
  headers: Record<string, string> = BROWSER_HEADERS,
  ip = HOME_IP
): Promise<PlainResponse> {
  return postWithoutFetchMetadata(
    '/api/users/delete-account',
    {
      ...headers,
      cookie,
      'x-forwarded-for': ip,
      ...(body == null ? {} : { 'content-type': 'application/json' }),
    },
    body == null ? undefined : JSON.stringify(body)
  );
}

function requestCode(cookie: string) {
  return fetch(`${base}/api/users/delete-account/code`, {
    method: 'POST',
    headers: { ...BROWSER_HEADERS, cookie, 'x-forwarded-for': HOME_IP },
  });
}

function sentCode(): string {
  const calls = holder.sendDeletionCode!.mock.calls;
  return calls[calls.length - 1][1] as string;
}

async function signIn(
  email: string,
  headers: Record<string, string>
): Promise<string> {
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = http.request(
      `${base}/api/users/login`,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'x-forwarded-for': HOME_IP,
        },
      },
      (response) => {
        response.resume();
        resolve(response);
      }
    );
    request.on('error', reject);
    request.end(JSON.stringify({ email, password: RIGHT_PW }));
  });
  expect(res.statusCode).toBe(200);
  const cookie = (res.headers['set-cookie'] ?? []).join(';');
  const token = /token=([^;]+)/.exec(cookie)?.[1];
  expect(token).toEqual(expect.any(String));
  return `token=${token}`;
}

describe('POST /api/users/delete-account from the web', () => {
  it('refuses a delete without proof with a coded error and deletes nothing', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(await webSession(account), {
      confirmed: true,
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      code: 'reauth_required',
      method: 'password',
    });
    expect(deleteUser).not.toHaveBeenCalled();
    expect(cancelUserSubscriptions).not.toHaveBeenCalled();
  });

  it('names the emailed code as the proof for an account that signs in with a provider', async () => {
    const account = await addAccount('learner@example.com');
    await holder.db!('oauth_identities').insert({
      provider: 'google',
      subject: 'google-subject-1',
      user_id: account.id,
    });

    const res = await deleteAccount(await webSession(account), {});

    expect(await res.json()).toEqual({
      code: 'reauth_required',
      method: 'email_code',
    });
  });

  it('refuses a wrong password', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(await webSession(account), {
      password: WRONG_PW,
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: 'reauth_failed' });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('deletes with the right password and cancels the paid plan first', async () => {
    const account = await addAccount('payer@example.com');

    const res = await deleteAccount(await webSession(account), {
      password: RIGHT_PW,
    });

    expect(res.status).toBe(200);
    expect(cancelUserSubscriptions).toHaveBeenCalledWith(
      'payer@example.com',
      'immediate',
      true
    );
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('sends no deletion notice after a proven deletion', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(await webSession(account), {
      password: RIGHT_PW,
    });

    expect(res.status).toBe(200);
    expect(holder.sendDeletedNotice).not.toHaveBeenCalled();
  });

  it('keeps the 409 for a plan out of reach once the password is right', async () => {
    const account = await addAccount('payer@example.com');
    hasPlanOutOfReach.mockResolvedValue(true);

    const res = await deleteAccount(await webSession(account), {
      password: RIGHT_PW,
    });

    expect(res.status).toBe(409);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses a password on an account whose password was retired', async () => {
    const account = await addAccount(
      'learner@example.com',
      retiredPassword(bcrypt.hashSync(RIGHT_PW, 4))
    );

    const res = await deleteAccount(await webSession(account), {
      password: RIGHT_PW,
    });

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('the emailed deletion code', () => {
  it('deletes a passwordless account with the code it was sent', async () => {
    const account = await addAccount(
      'google-user@example.com',
      bcrypt.hashSync('random-uuid-nobody-knows', 4)
    );
    const session = await webSession(account);

    const sent = await requestCode(session);
    expect(sent.status).toBe(200);
    expect(holder.sendDeletionCode).toHaveBeenCalledWith(
      'google-user@example.com',
      expect.stringMatching(/^\d{6}$/)
    );

    const res = await deleteAccount(session, { code: sentCode() });

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('stores only a hash of the code', async () => {
    const account = await addAccount('learner@example.com');
    await requestCode(await webSession(account));

    const rows = await holder.db!('account_deletion_codes').select('code_hash');

    expect(rows).toHaveLength(1);
    expect(rows[0].code_hash).not.toContain(sentCode());
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a code used once already', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    await requestCode(session);
    const code = sentCode();
    hasPlanOutOfReach.mockResolvedValueOnce(true);
    expect((await deleteAccount(session, { code })).status).toBe(409);

    const reused = await deleteAccount(session, { code });

    expect(reused.status).toBe(403);
    expect(await reused.json()).toEqual({ code: 'reauth_failed' });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses a code after 10 minutes', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    await requestCode(session);
    vi.setSystemTime(new Date('2026-12-28T09:10:01Z'));

    const res = await deleteAccount(session, { code: sentCode() });

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('accepts a code just before it expires', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    await requestCode(session);
    vi.setSystemTime(new Date('2026-12-28T09:09:59Z'));

    expect((await deleteAccount(session, { code: sentCode() })).status).toBe(
      200
    );
  });

  it('refuses a code sent to another account', async () => {
    const owner = await addAccount('learner@example.com');
    const intruder = await addAccount('intruder@example.com');
    await requestCode(await webSession(owner));

    const res = await deleteAccount(await webSession(intruder), {
      code: sentCode(),
    });

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('retires the earlier code when a new one is sent', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    vi.spyOn(crypto, 'randomInt')
      .mockImplementationOnce(() => 123456)
      .mockImplementationOnce(() => 654321);
    await requestCode(session);
    await requestCode(session);

    expect((await deleteAccount(session, { code: '123456' })).status).toBe(403);
    expect((await deleteAccount(session, { code: '654321' })).status).toBe(200);
  });

  it('sends at most three codes when five are asked for at once', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);

    const statuses = (
      await Promise.all(Array.from({ length: 5 }, () => requestCode(session)))
    )
      .map((res) => res.status)
      .sort();

    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(holder.sendDeletionCode).toHaveBeenCalledTimes(3);
  });

  it('keeps one live code when two are asked for at once', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);

    await Promise.all([requestCode(session), requestCode(session)]);
    const sent = holder.sendDeletionCode!.mock.calls.map(
      ([, code]) => code as string
    );
    const accepted = [];
    for (const code of sent) {
      hasPlanOutOfReach.mockResolvedValueOnce(true);
      accepted.push((await deleteAccount(session, { code })).status);
    }

    expect(sent).toHaveLength(2);
    expect(accepted.sort()).toEqual([403, 409]);
  });

  it('answers an error and refuses the code whose email failed', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    holder.sendDeletionCode!.mockRejectedValueOnce(
      new EmailSendError('Service Unavailable', 503)
    );

    const failed = await requestCode(session);
    const undelivered = sentCode();

    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ code: 'send_failed' });
    expect((await deleteAccount(session, { code: undelivered })).status).toBe(
      403
    );
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('a failed send still counts toward the three codes', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    holder.sendDeletionCode!.mockRejectedValueOnce(
      new EmailSendError('timeout of 10000ms exceeded', 'ECONNABORTED')
    );
    expect((await requestCode(session)).status).toBe(502);

    const statuses = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      statuses.push((await requestCode(session)).status);
    }

    expect(statuses).toEqual([200, 200, 429]);
    expect(holder.sendDeletionCode).toHaveBeenCalledTimes(3);
  });

  it('keeps the earlier code working after a failed resend', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await requestCode(session)).status).toBe(200);
    const delivered = sentCode();
    holder.sendDeletionCode!.mockRejectedValueOnce(
      new EmailSendError('Bad Gateway', 502)
    );
    expect((await requestCode(session)).status).toBe(502);

    const res = await deleteAccount(session, { code: delivered });

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('sends at most three codes every 15 minutes', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);

    const statuses = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      statuses.push((await requestCode(session)).status);
    }

    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(holder.sendDeletionCode).toHaveBeenCalledTimes(3);
  });

  it('answers 429 after 10 wrong codes from one network, even for the right one', async () => {
    const account = await addAccount('learner@example.com');
    const session = await webSession(account);
    await requestCode(session);
    const code = sentCode();
    const wrong = code === '000000' ? '111111' : '000000';

    const statuses = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      statuses.push(
        (
          await deleteAccount(
            session,
            { code: wrong },
            BROWSER_HEADERS,
            ATTACKER_IP
          )
        ).status
      );
    }
    const limited = await deleteAccount(
      session,
      { code },
      BROWSER_HEADERS,
      ATTACKER_IP
    );

    expect(statuses).toEqual(Array(10).fill(403));
    expect(limited.status).toBe(429);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('GET /api/users/delete-account/proof', () => {
  it('names the password for an account with one', async () => {
    const account = await addAccount('learner@example.com');

    const res = await fetch(`${base}/api/users/delete-account/proof`, {
      headers: { cookie: await webSession(account) },
    });

    expect(await res.json()).toEqual({ method: 'password' });
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('the iOS/Mac app', () => {
  it("the iOS/Mac app's bare request still deletes the account it signed in to", async () => {
    const account = await addAccount('learner@example.com');
    const session = await signIn(account.email, APP_HEADERS);

    const res = await deleteAccount(session, null, APP_HEADERS);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it("the iOS/Mac app's bare request still deletes with a session from before the mark", async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(
      await sessionFromBeforeTheMark(account),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it("the iOS/Mac app's bare request still deletes with an unmarked session the old build minted during the cutover", async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(
      await unmarkedSessionIssuedAt(
        account,
        new Date(MARKED_SESSIONS_SINCE.getTime() + 5 * 60 * 1000)
      ),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it("the iOS/Mac app's bare request still deletes with an unmarked session minted a second before the cutover margin ends", async () => {
    const account = await addAccount('learner@example.com');
    vi.setSystemTime(new Date('2026-12-30T09:00:00Z'));

    const res = await deleteAccount(
      await unmarkedSessionIssuedAt(
        account,
        new Date(MARKED_SESSIONS_SINCE.getTime() + DAY_MS - 1000)
      ),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('emails the account a notice after a bare request deletes it', async () => {
    const account = await addAccount('learner@example.com');

    await deleteAccount(await appSession(account), null, APP_HEADERS);

    expect(holder.sendDeletedNotice).toHaveBeenCalledWith(
      'learner@example.com',
      null
    );
  });

  it('still answers 200 when the deletion notice fails to send', async () => {
    const account = await addAccount('learner@example.com');
    holder.sendDeletedNotice!.mockRejectedValue(new Error('mail down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await deleteAccount(
      await appSession(account),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('sends no notice when the bare request deleted nothing', async () => {
    const account = await addAccount('payer@example.com');
    hasPlanOutOfReach.mockResolvedValue(true);

    await deleteAccount(await appSession(account), null, APP_HEADERS);

    expect(holder.sendDeletedNotice).not.toHaveBeenCalled();
  });

  it('deletes for an app session whatever headers the delete carries', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(await appSession(account), null);

    expect(res.status).toBe(200);
  });

  it("keeps the app's out-of-reach answer", async () => {
    const account = await addAccount('payer@example.com');
    hasPlanOutOfReach.mockResolvedValue(true);

    const res = await deleteAccount(
      await appSession(account),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      message: expect.stringContaining('support@2anki.net'),
    });
  });

  it('is not throttled when its bare request fails', async () => {
    const account = await addAccount('payer@example.com');
    const session = await appSession(account);
    hasPlanOutOfReach.mockResolvedValue(true);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await deleteAccount(session, null, APP_HEADERS);
    }

    expect((await deleteAccount(session, null, APP_HEADERS)).status).toBe(409);
  });

  it('still checks a password the app sends', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(
      await appSession(account),
      { password: WRONG_PW },
      APP_HEADERS
    );

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('a web session dressed as the app', () => {
  it('refuses a browser-minted session that sends the app user agent', async () => {
    const account = await addAccount('learner@example.com');
    const session = await signIn(account.email, BROWSER_HEADERS);

    const res = await deleteAccount(session, null, APP_HEADERS);

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses an unmarked session issued after the old build stopped serving, even from an app-shaped request', async () => {
    const account = await addAccount('learner@example.com');
    vi.setSystemTime(new Date('2026-12-30T09:00:00Z'));

    const res = await deleteAccount(
      await unmarkedSessionIssuedAt(
        account,
        new Date(MARKED_SESSIONS_SINCE.getTime() + DAY_MS + 1000)
      ),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      code: 'reauth_required',
      method: 'password',
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses an unmarked session when the start of marked sessions is not recorded', async () => {
    const account = await addAccount('learner@example.com');
    await holder.db!('knex_migrations').del();

    const res = await deleteAccount(
      await sessionFromBeforeTheMark(account),
      null,
      APP_HEADERS
    );

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses a session from before the mark when a browser sends the delete', async () => {
    const account = await addAccount('learner@example.com');

    const res = await deleteAccount(
      await sessionFromBeforeTheMark(account),
      null,
      BROWSER_HEADERS
    );

    expect(res.status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('refuses a forged app session signed with another secret', async () => {
    const account = await addAccount('learner@example.com');
    const forged = jwt.sign(
      { userId: account.id, client: 'app' },
      'not-the-secret'
    );
    await holder.db!('access_tokens').insert({
      token: forged,
      owner: account.id,
    });

    const res = await deleteAccount(`token=${forged}`, null, APP_HEADERS);

    expect(res.status).toBe(401);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

interface SignInResponse {
  status: number;
  token: string | undefined;
}

function send(
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string>,
  body?: string
): Promise<SignInResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${base}${path}`,
      {
        method,
        headers: { ...headers, 'x-forwarded-for': HOME_IP },
      },
      (response) => {
        response.resume();
        const cookies = (response.headers['set-cookie'] ?? []).join(';');
        resolve({
          status: response.statusCode ?? 0,
          token: /(?:^|;)\s*token=([^;]+)/.exec(cookies)?.[1],
        });
      }
    );
    request.on('error', reject);
    request.end(body);
  });
}

const json = (headers: Record<string, string>) => ({
  ...headers,
  'content-type': 'application/json',
});

type SignInRoute = (headers: Record<string, string>) => Promise<SignInResponse>;

const OAUTH_STATE = 'oauth-state-nonce';
const SIGN_IN_EMAIL = 'learner@example.com';

const signInRoutes: Array<[string, SignInRoute]> = [
  [
    'POST /api/users/login',
    async (headers) => {
      await addAccount(SIGN_IN_EMAIL);
      return send(
        'POST',
        '/api/users/login',
        json(headers),
        JSON.stringify({ email: SIGN_IN_EMAIL, password: RIGHT_PW })
      );
    },
  ],
  [
    'POST /api/users/register',
    (headers) =>
      send(
        'POST',
        '/api/users/register',
        json(headers),
        JSON.stringify({ email: 'new-learner@example.com', password: RIGHT_PW })
      ),
  ],
  [
    'GET /api/users/auth/google',
    async (headers) => {
      await addAccount(SIGN_IN_EMAIL);
      vi.spyOn(
        AuthenticationService.prototype,
        'loginWithGoogle'
      ).mockResolvedValue({ ok: true, email: SIGN_IN_EMAIL, name: 'Learner' });
      return send(
        'GET',
        `/api/users/auth/google?code=google-code&state=${OAUTH_STATE}`,
        { ...headers, cookie: `${GOOGLE_STATE_COOKIE}=${OAUTH_STATE}` }
      );
    },
  ],
  [
    'GET /api/users/auth/microsoft',
    async (headers) => {
      await addAccount(SIGN_IN_EMAIL);
      vi.spyOn(
        AuthenticationService.prototype,
        'loginWithMicrosoft'
      ).mockResolvedValue({
        subject: 'microsoft-subject-1',
        email: SIGN_IN_EMAIL,
        name: 'Learner',
        emailVerified: true,
      } as Awaited<ReturnType<AuthenticationService['loginWithMicrosoft']>>);
      return send(
        'GET',
        `/api/users/auth/microsoft?code=microsoft-code&state=${OAUTH_STATE}`,
        { ...headers, cookie: `${MICROSOFT_STATE_COOKIE}=${OAUTH_STATE}` }
      );
    },
  ],
  [
    'POST /auth/apple/callback',
    async (headers) => {
      await addAccount(SIGN_IN_EMAIL);
      vi.spyOn(
        AuthenticationService.prototype,
        'loginWithApple'
      ).mockResolvedValue({
        ok: true,
        subject: 'apple-subject-1',
        email: SIGN_IN_EMAIL,
        emailVerified: true,
      });
      return send(
        'POST',
        '/auth/apple/callback',
        {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          cookie: `apple_login_state=${OAUTH_STATE}`,
        },
        `code=apple-code&state=${OAUTH_STATE}`
      );
    },
  ],
  [
    'GET /api/users/auth/notion',
    async (headers) => {
      await addAccount(SIGN_IN_EMAIL);
      vi.spyOn(
        AuthenticationService.prototype,
        'loginWithNotion'
      ).mockResolvedValue({
        email: SIGN_IN_EMAIL,
        name: 'Learner',
        emailVerified: true,
        accessData: { access_token: 'notion-access', bot_id: 'bot-1' },
      });
      return send(
        'GET',
        `/api/users/auth/notion?code=notion-code&state=${NOTION_LOGIN_STATE_PREFIX}${OAUTH_STATE}`,
        { ...headers, cookie: `${NOTION_STATE_COOKIE}=${OAUTH_STATE}` }
      );
    },
  ],
  [
    'GET /api/users/magic/:token',
    async (headers) => {
      const account = await addAccount(SIGN_IN_EMAIL);
      const magicToken = 'magic-link-token-for-the-table';
      await holder.db!('magic_tokens').insert({
        token: hmacToken(magicToken),
        owner: account.id,
        purpose: 'login',
        expires_at: new Date('2026-12-28T09:10:00Z'),
      });
      return send('GET', `/api/users/magic/${magicToken}`, {
        ...headers,
        cookie: `magic_link_binding=${magicLinkBindingFor(magicToken)}`,
      });
    },
  ],
];

describe('the client a sign-in marks its session with', () => {
  it.each(signInRoutes)(
    '%s marks a session from the app sign-in sheet as the app',
    async (_route, signInThrough) => {
      const res = await signInThrough(APP_WEB_SHEET_HEADERS);

      expect(res.token).toEqual(expect.any(String));
      expect(jwt.decode(res.token!)).toMatchObject({ client: 'app' });
    }
  );

  it.each(signInRoutes)(
    '%s marks a session from Safari as the web',
    async (_route, signInThrough) => {
      const res = await signInThrough(BROWSER_HEADERS);

      expect(res.token).toEqual(expect.any(String));
      expect(jwt.decode(res.token!)).toMatchObject({ client: 'web' });
    }
  );
});

describe('the iOS/Mac app after signing in', () => {
  it('deletes with a bare request after a password sign-in in the app sheet', async () => {
    const account = await addAccount('learner@example.com');
    const session = await signIn(account.email, APP_WEB_SHEET_HEADERS);

    const res = await deleteAccount(session, null, APP_DELETE_HEADERS);

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });

  it('deletes with a bare request after a native Apple sign-in', async () => {
    await addAccount('learner@example.com');
    vi.spyOn(
      AuthenticationService.prototype,
      'verifyAppleIdentityToken'
    ).mockResolvedValue({
      ok: true,
      subject: 'apple-native-subject',
      email: 'learner@example.com',
    });
    const signedIn = await send(
      'POST',
      '/auth/apple/native',
      json(APP_DELETE_HEADERS),
      JSON.stringify({ identityToken: 'apple-identity-token' })
    );
    expect(signedIn.status).toBe(200);

    const res = await deleteAccount(
      `token=${signedIn.token}`,
      null,
      APP_DELETE_HEADERS
    );

    expect(res.status).toBe(200);
    expect(deleteUser).toHaveBeenCalledTimes(1);
  });
});
