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
import { inspect } from 'node:util';
import type { AddressInfo } from 'node:net';
import express from 'express';
import knex from 'knex';
import Stripe from 'stripe';

import WebhooksRouter from './WebhookRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { getLastStripeWebhookAt } from '../services/stripeWebhookTimestamp';

const ENDPOINT_SECRET = 'whsec_fake_secret_for_signature_tests_only';
const WRONG_SECRET = 'whsec_fake_other_secret_not_the_endpoint';
const UNHANDLED_EVENT_TYPE = 'customer.created';
const GENERIC_FAILURE_BODY = { message: 'invalid signature' };

const signer = new Stripe('sk_test_fake_key_for_signature_tests');

const eventPayload = () =>
  JSON.stringify({
    id: 'evt_signature_test',
    object: 'event',
    type: UNHANDLED_EVENT_TYPE,
    data: { object: { id: 'cus_signature_test', object: 'customer' } },
  });

const signatureFor = (payload: string, secret: string) =>
  signer.webhooks.generateTestHeaderString({ payload, secret });

const flipOneByte = (payload: string) => {
  const bytes = new TextEncoder().encode(payload);
  bytes[payload.indexOf('cus_signature_test')] = 'C'.charCodeAt(0);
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

const recordedErrorCodes = async () =>
  (await holder.db!('user_visible_errors').select('surface', 'code')).map(
    (row: { surface: string; code: string }) => `${row.surface}:${row.code}`
  );

interface PostResult {
  status: number;
  body: string;
}

describe('Stripe webhook signature verification over HTTP', () => {
  let server: http.Server;
  let baseUrl: string;
  const previousEndpointSecret = process.env.STRIPE_ENDPOINT_SECRET;
  const previousStripeKey = process.env.STRIPE_KEY;

  const post = async (
    body: string | Uint8Array<ArrayBuffer>,
    signature: string | null
  ): Promise<PostResult> => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (signature != null) {
      headers['stripe-signature'] = signature;
    }
    const response = await fetch(`${baseUrl}/webhook`, {
      method: 'POST',
      headers,
      body,
    });
    return { status: response.status, body: await response.text() };
  };

  beforeAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = ENDPOINT_SECRET;
    process.env.STRIPE_KEY = 'sk_test_fake_key_for_signature_tests';
  });

  afterAll(() => {
    process.env.STRIPE_ENDPOINT_SECRET = previousEndpointSecret;
    process.env.STRIPE_KEY = previousStripeKey;
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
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

  it('accepts a payload signed with the endpoint secret', async () => {
    const payload = eventPayload();
    const verifiedAt = new Date('2026-12-09T10:00:00Z');
    vi.setSystemTime(verifiedAt);

    const result = await post(payload, signatureFor(payload, ENDPOINT_SECRET));

    expect(result.status).toBe(200);
    expect(getLastStripeWebhookAt()).toBe(verifiedAt.getTime());
    expect(await recordedErrorCodes()).toEqual([]);
  });

  it.each([
    {
      name: 'the same payload with one byte changed',
      body: () => flipOneByte(eventPayload()),
      signature: () => signatureFor(eventPayload(), ENDPOINT_SECRET),
    },
    {
      name: 'a payload signed with a different secret',
      body: eventPayload,
      signature: () => signatureFor(eventPayload(), WRONG_SECRET),
    },
    {
      name: 'a payload with no stripe-signature header',
      body: eventPayload,
      signature: () => null,
    },
  ])('rejects $name with 401', async ({ body, signature }) => {
    const before = getLastStripeWebhookAt();
    vi.setSystemTime(new Date('2026-12-09T11:00:00Z'));

    const result = await post(body(), signature());

    expect(result.status).toBe(401);
    expect(JSON.parse(result.body)).toEqual(GENERIC_FAILURE_BODY);
    expect(getLastStripeWebhookAt()).toBe(before);
    expect(await recordedErrorCodes()).toEqual([
      'stripe_webhook:stripe_webhook_signature_invalid',
    ]);
  });

  it('keeps the library error text and the endpoint secret out of the failure response', async () => {
    const payload = eventPayload();

    const result = await post(payload, signatureFor(payload, WRONG_SECRET));

    expect(result.body).not.toContain('Webhook Error');
    expect(result.body).not.toContain('No signatures found');
    expect(result.body).not.toContain(ENDPOINT_SECRET);
    expect(result.body).not.toContain(WRONG_SECRET);
  });

  it('keeps the signature header and the event payload out of the logs', async () => {
    const buyerEmail = 'buyer_test_123@example.invalid';
    const payload = JSON.stringify({
      id: 'evt_signature_log_test',
      object: 'event',
      type: UNHANDLED_EVENT_TYPE,
      data: { object: { id: 'cus_signature_test', email: buyerEmail } },
    });
    const signature = signatureFor(payload, WRONG_SECRET);
    const errorSpy = vi.mocked(console.error);

    const result = await post(payload, signature);

    const logged = errorSpy.mock.calls
      .map((args) => inspect(args, { depth: null }))
      .join('\n');
    expect(result.status).toBe(401);
    expect(logged).toContain('No signatures found');
    expect(logged).not.toContain(buyerEmail);
    expect(logged).not.toContain('cus_signature_test');
    expect(logged).not.toContain(signature.split(',v1=')[1]);
  });

  it('rejects a correctly signed payload once JSON parsing runs before the router', async () => {
    const parsedFirst = express();
    parsedFirst.use(defaultJsonBody());
    parsedFirst.use(WebhooksRouter());
    const misordered = http.createServer(parsedFirst);
    await new Promise<void>((resolve) => misordered.listen(0, resolve));
    const port = (misordered.address() as AddressInfo).port;
    const payload = eventPayload();

    const response = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signatureFor(payload, ENDPOINT_SECRET),
      },
      body: payload,
    });
    const body = await response.text();
    await new Promise<void>((resolve) => misordered.close(() => resolve()));

    expect(response.status).toBe(401);
    expect(JSON.parse(body)).toEqual(GENERIC_FAILURE_BODY);
    expect(await recordedErrorCodes()).toEqual([
      'stripe_webhook:stripe_webhook_signature_invalid',
    ]);
  });
});
