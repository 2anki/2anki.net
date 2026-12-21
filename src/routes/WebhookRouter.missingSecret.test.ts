import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import knex from 'knex';
import Stripe from 'stripe';

import WebhooksRouter from './WebhookRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { getLastStripeWebhookAt } from '../services/stripeWebhookTimestamp';

const SIGNING_SECRET = 'whsec_fake_secret_for_missing_secret_tests';

const signer = new Stripe('sk_test_fake_key_for_missing_secret_tests');

const payload = JSON.stringify({
  id: 'evt_missing_secret_test',
  object: 'event',
  type: 'customer.created',
  data: { object: { id: 'cus_missing_secret_test', object: 'customer' } },
});

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('user_visible_errors', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('surface');
    t.string('code');
    t.text('context');
    t.timestamp('occurred_at').defaultTo(db.fn.now());
  });
  return db;
}

describe('Stripe webhook with no endpoint secret configured', () => {
  let server: http.Server;
  let baseUrl: string;
  const previousEndpointSecret = process.env.STRIPE_ENDPOINT_SECRET;
  const previousStripeKey = process.env.STRIPE_KEY;

  beforeAll(() => {
    process.env.STRIPE_KEY = 'sk_test_fake_key_for_missing_secret_tests';
  });

  afterAll(() => {
    if (previousEndpointSecret == null) {
      delete process.env.STRIPE_ENDPOINT_SECRET;
    } else {
      process.env.STRIPE_ENDPOINT_SECRET = previousEndpointSecret;
    }
    process.env.STRIPE_KEY = previousStripeKey;
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    holder.db = await makeDatabase();
    const app = express();
    app.use(WebhooksRouter());
    app.use(defaultJsonBody());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await holder.db!.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'unset', secret: null },
    { name: 'empty', secret: '' },
  ])(
    'rejects a correctly signed payload with 401 when the secret is $name',
    async ({ secret }) => {
      if (secret == null) {
        delete process.env.STRIPE_ENDPOINT_SECRET;
      } else {
        process.env.STRIPE_ENDPOINT_SECRET = secret;
      }
      const before = getLastStripeWebhookAt();
      vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));

      const response = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': signer.webhooks.generateTestHeaderString({
            payload,
            secret: SIGNING_SECRET,
          }),
        },
        body: payload,
      });

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ message: 'invalid signature' });
      expect(getLastStripeWebhookAt()).toBe(before);
      const rows = await holder.db!('user_visible_errors').select(
        'surface',
        'code'
      );
      expect(rows).toEqual([
        {
          surface: 'stripe_webhook',
          code: 'stripe_webhook_signature_invalid',
        },
      ]);
    }
  );
});
