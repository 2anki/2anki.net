import { vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';

vi.mock('../../data_layer', async (importActual) => {
  const actual = await importActual<typeof import('../../data_layer')>();
  const { default: knex } = await import('knex');
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  return { ...actual, getDatabase: () => database };
});

const verifyTransaction = vi.fn();

vi.mock('../../services/AppleStoreKitService', async (importActual) => ({
  ...(await importActual<
    typeof import('../../services/AppleStoreKitService')
  >()),
  createAppleStoreKitService: () => ({ verifyTransaction }),
}));

import IapRouter from '../IapRouter';
import ApkgRouter from '../ApkgRouter';
import UploadRouter from '../UploadRouter';
import { getDatabase } from '../../data_layer';

const KEPT_ORIGINS = [
  'https://2anki.net',
  'https://2anki.com',
  'https://notion.2anki.com',
];

const REMOVED_ORIGINS = [
  'https://dev.notion2anki.alemayhu.com',
  'https://dev.2anki.net',
  'https://notion.2anki.net',
  'https://dev.notion.2anki.net',
  'https://staging.2anki.net',
  'https://app.2anki.net',
  'https://templates.2anki.net',
];

const UNKNOWN_ORIGIN = 'https://unknown.example';
const SESSION_SECRET = 'allowed-origin-session-secret';
const OWNER = 5151;
const SESSION = jwt.sign({ userId: OWNER }, SESSION_SECRET);

let server: http.Server;
let baseUrl: string;

async function seedSession() {
  const database = getDatabase();
  await database.schema.createTable('users', (t) => {
    t.integer('id').primary();
    t.text('email').notNullable();
    t.boolean('patreon').defaultTo(false);
    t.boolean('email_verified').defaultTo(false);
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('access_tokens', (t) => {
    t.integer('owner').notNullable();
    t.text('token').notNullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('subscriptions', (t) => {
    t.increments('id').primary();
    t.text('email');
    t.text('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('user_passes', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.text('kind').notNullable();
    t.timestamp('expires_at').notNullable();
    t.text('stripe_payment_intent_id');
  });
  await database('users').insert({ id: OWNER, email: 'ios@example.com' });
  await database('access_tokens').insert({ owner: OWNER, token: SESSION });
}

beforeAll(async () => {
  vi.stubEnv('SECRET', SESSION_SECRET);
  vi.stubEnv('STRIPE_KEY', '');
  vi.stubEnv('SPACES_ENDPOINT', 'https://allowed-origin-storage.invalid');
  vi.stubEnv('SPACES_DEFAULT_BUCKET_NAME', 'allowed-origin-bucket');
  await seedSession();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(IapRouter());
  app.use(ApkgRouter());
  app.use(UploadRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await getDatabase().destroy();
  vi.unstubAllEnvs();
});

const redeem = (
  headers: Record<string, string>,
  body: Record<string, string> = { jws: 'x', product_id: 'y' }
) =>
  fetch(`${baseUrl}/api/iap/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const describeResponse = async (response: Response) => ({
  status: response.status,
  allowOrigin: response.headers.get('access-control-allow-origin'),
  body: await response.text(),
});

describe('RequireAllowedOrigin on POST /api/iap/redeem', () => {
  it.each(KEPT_ORIGINS)(
    'lets a signed-out request from %s through with its CORS header',
    async (origin) => {
      const result = await describeResponse(await redeem({ origin }));

      expect(result).toEqual({
        status: 401,
        allowOrigin: origin,
        body: JSON.stringify({ message: 'Authentication required' }),
      });
    }
  );

  it.each(KEPT_ORIGINS)(
    'lets a signed-in request from %s reach the controller with its CORS header',
    async (origin) => {
      const response = await redeem({ origin, cookie: `token=${SESSION}` }, {});
      const result = await describeResponse(response);

      expect({
        status: result.status,
        allowOrigin: result.allowOrigin,
      }).toEqual({ status: 400, allowOrigin: origin });
      expect(JSON.parse(result.body)).toMatchObject({ ok: false });
      expect(verifyTransaction).not.toHaveBeenCalled();
    }
  );

  it('refuses an unknown origin with 403 and no CORS header', async () => {
    const result = await describeResponse(
      await redeem({ origin: UNKNOWN_ORIGIN })
    );

    expect(result).toEqual({ status: 403, allowOrigin: null, body: '' });
  });

  it.each(REMOVED_ORIGINS)(
    'refuses %s the same way as an unknown origin',
    async (origin) => {
      const unknown = await describeResponse(
        await redeem({ origin: UNKNOWN_ORIGIN })
      );
      const removed = await describeResponse(await redeem({ origin }));

      expect(removed).toEqual(unknown);
    }
  );

  it('refuses a removed origin even with a valid session', async () => {
    const result = await describeResponse(
      await redeem(
        {
          origin: 'https://dev.notion2anki.alemayhu.com',
          cookie: `token=${SESSION}`,
        },
        {}
      )
    );

    expect(result).toEqual({ status: 403, allowOrigin: null, body: '' });
  });

  it('answers a request with no Origin header with 400 unknown origin', async () => {
    const result = await describeResponse(await redeem({}));

    expect(result).toEqual({
      status: 400,
      allowOrigin: null,
      body: 'unknown origin',
    });
  });
});

describe.each(['/api/apkg/import', '/api/upload/dropbox'])(
  'RequireAllowedOrigin on POST %s',
  (path) => {
    const post = (origin: string) =>
      fetch(`${baseUrl}${path}`, { method: 'POST', headers: { origin } });

    it.each(KEPT_ORIGINS)(
      'lets a signed-out request from %s through with its CORS header',
      async (origin) => {
        const result = await describeResponse(await post(origin));

        expect({
          status: result.status,
          allowOrigin: result.allowOrigin,
        }).toEqual({ status: 401, allowOrigin: origin });
      }
    );

    it.each([...REMOVED_ORIGINS, UNKNOWN_ORIGIN])(
      'refuses %s with 403 and no CORS header',
      async (origin) => {
        const result = await describeResponse(await post(origin));

        expect(result).toEqual({ status: 403, allowOrigin: null, body: '' });
      }
    );
  }
);
