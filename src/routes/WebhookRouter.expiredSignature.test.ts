import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));
const sinkRecord = vi.hoisted(() => vi.fn());
const sendRecoveryEmail = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendAbandonedCheckoutRecoveryEmail: sendRecoveryEmail,
  })),
}));

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: sinkRecord }),
}));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import knex from 'knex';
import Stripe from 'stripe';

import WebhooksRouter from './WebhookRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';

const ENDPOINT_SECRET = 'whsec_fake_secret_for_expired_signature_tests';
const WRONG_SECRET = 'whsec_fake_other_secret_for_expired_tests';

const signer = new Stripe('sk_test_fake_key_for_expired_signature_tests');

const expiredPayload = () =>
  JSON.stringify({
    id: 'evt_expired_signature_test',
    object: 'event',
    type: 'checkout.session.expired',
    data: {
      object: {
        id: 'cs_expired_signature_test',
        object: 'checkout.session',
        mode: 'payment',
        customer_details: { email: 'buyer@example.com' },
        metadata: { pass_kind: '24h', pass_anonymous: '1' },
      },
    },
  });

const signatureFor = (payload: string, secret: string) =>
  signer.webhooks.generateTestHeaderString({ payload, secret });

const flipOneByte = (payload: string) => {
  const bytes = new TextEncoder().encode(payload);
  bytes[payload.indexOf('cs_expired_signature_test')] = 'C'.charCodeAt(0);
  return bytes;
};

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

const recordedEventNames = () =>
  sinkRecord.mock.calls.map(([row]) => (row as { name: string }).name);

describe('checkout.session.expired with an invalid Stripe signature', () => {
  let server: http.Server;
  let baseUrl: string;
  const previousEndpointSecret = process.env.STRIPE_ENDPOINT_SECRET;
  const previousStripeKey = process.env.STRIPE_KEY;

  beforeAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = ENDPOINT_SECRET;
    process.env.STRIPE_KEY = 'sk_test_fake_key_for_expired_signature_tests';
  });

  afterAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = previousEndpointSecret;
    process.env.STRIPE_KEY = previousStripeKey;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sinkRecord.mockClear();
    sendRecoveryEmail.mockClear();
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
    vi.restoreAllMocks();
  });

  it.each([
    {
      name: 'the same payload with one byte changed',
      body: () => flipOneByte(expiredPayload()),
      signature: () => signatureFor(expiredPayload(), ENDPOINT_SECRET),
    },
    {
      name: 'a payload signed with a different secret',
      body: expiredPayload,
      signature: () => signatureFor(expiredPayload(), WRONG_SECRET),
    },
    {
      name: 'a payload with no stripe-signature header',
      body: expiredPayload,
      signature: () => null,
    },
  ])(
    'rejects $name without recording checkout_expired or sending email',
    async ({ body, signature }) => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      const signed = signature();
      if (signed != null) {
        headers['stripe-signature'] = signed;
      }

      const response = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers,
        body: body(),
      });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(recordedEventNames()).not.toContain('checkout_expired');
      expect(sendRecoveryEmail).not.toHaveBeenCalled();
    }
  );
});
