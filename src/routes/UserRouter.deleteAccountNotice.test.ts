import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  send: vi.fn().mockResolvedValue([{ statusCode: 202 }, {}]),
  deleteByPrefix: vi.fn().mockResolvedValue(0),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: holder.send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../lib/storage/StorageHandler', () => ({
  default: class {
    deleteByPrefix = holder.deleteByPrefix;
  },
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import KnexConfig from '../KnexConfig';
import UserRouter from './UserRouter';
import { SubscriptionService } from '../services/SubscriptionService';
import { getEmailStrings } from '../services/EmailService/i18n';
import { emailHash } from '../lib/emailHash';

const SECRET = 'delete-account-notice-secret';
const SAMPLE_HASH = 'hashed-pw';
const APP_HEADERS = {
  'user-agent': '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0',
  origin: 'https://2anki.net',
};

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'the notice after the iOS/Mac app deletes an account (integration)',
  () => {
    let server: http.Server;
    let base: string;
    let email: string;
    let userId: number | undefined;
    let sequence = 0;

    beforeAll(() => {
      holder.db = knex(KnexConfig);
    });

    afterAll(() => holder.db?.destroy());

    beforeEach(async () => {
      vi.stubEnv('SECRET', SECRET);
      vi.stubEnv('THE_HASHING_SECRET', 'delete-account-notice-hashing-secret');
      vi.stubEnv('SENDGRID_API_KEY', 'test-key');
      vi.stubEnv('NODE_ENV', 'test');
      vi.spyOn(console, 'info').mockImplementation(() => undefined);
      vi.spyOn(console, 'debug').mockImplementation(() => undefined);
      holder.send.mockClear();
      holder.deleteByPrefix.mockClear();
      vi.spyOn(
        SubscriptionService,
        'cancelUserSubscriptions'
      ).mockResolvedValue(undefined as never);
      vi.spyOn(SubscriptionService, 'hasPlanOutOfReach').mockResolvedValue(
        false
      );
      email = `notice-test-${process.pid}-${Date.now()}-${sequence++}@example.com`;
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
      if (userId != null) {
        await holder.db!('access_tokens').where({ owner: userId }).del();
        await holder.db!('users').where({ id: userId }).del();
        userId = undefined;
      }
      await holder.db!('deleted_user_usage')
        .where({ email_sha256: emailHash(email) })
        .del();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    async function appSessionFor(language: string): Promise<string> {
      const [row] = await holder.db!('users')
        .insert({ name: 'Lernende', email, password: SAMPLE_HASH, language })
        .returning('id');
      userId = row.id;
      const token = jwt.sign({ userId, client: 'app' }, SECRET, {
        expiresIn: '30d',
      });
      await holder.db!('access_tokens').insert({ token, owner: userId });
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

    it("is written in the deleted account's language", async () => {
      const cookie = await appSessionFor('de');

      const status = await bareAppDelete(cookie);

      expect(status).toBe(200);
      expect(holder.send).toHaveBeenCalledTimes(1);
      expect(holder.send.mock.calls[0][0]).toMatchObject({
        to: email,
        subject: getEmailStrings('de').accountDeletedNotice.subject,
      });
      expect(holder.deleteByPrefix).toHaveBeenCalledTimes(1);
      expect(await holder.db!('users').where({ email })).toEqual([]);
    });
  }
);
