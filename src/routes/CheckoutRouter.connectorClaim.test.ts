import { vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';

import PassCheckoutController from '../controllers/PassCheckoutController';
import { createConnectorClaim } from '../lib/mcp/connectorClaim';
import { CreatePassCheckoutUseCase } from '../usecases/checkout/CreatePassCheckoutUseCase';
import { makeResolveConnectorClaim } from './middleware/ResolveConnectorClaim';

const createSession = vi.fn();
const recordEvent = vi.fn();
const getById = vi.fn();

async function postPass(
  body: Record<string, unknown>,
  signedIn?: { owner: number; email: string }
) {
  const app = express();
  app.use(express.json());
  app.post(
    '/pass',
    (_req, res, next) => {
      Object.assign(res.locals, signedIn ?? {});
      next();
    },
    makeResolveConnectorClaim(() => ({ getById })),
    (req, res) =>
      new PassCheckoutController(
        new CreatePassCheckoutUseCase(
          { checkout: { sessions: { create: createSession } } } as never,
          'price_24h',
          '24h'
        ),
        '24h',
        { record: recordEvent },
        { execute: async () => 'off' as const }
      ).createSession(req, res)
  );
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}/pass`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  server.close();
  return createSession.mock.calls[0][0];
}

describe('a pass bought from a connector link', () => {
  const secret = process.env.SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SECRET = 'test-secret';
    createSession.mockResolvedValue({ url: 'https://checkout.stripe.com/s' });
    getById.mockResolvedValue({ id: 42, email: 'owner@example.com' });
  });

  afterAll(() => {
    if (secret == null) {
      delete process.env.SECRET;
    } else {
      process.env.SECRET = secret;
    }
  });

  it('attaches a signed-out purchase to the connector account', async () => {
    const claim = createConnectorClaim(42)!;

    const session = await postPass({ claim_uid: claim });

    expect(session.metadata).toMatchObject({ user_id: '42', pass_kind: '24h' });
    expect(session.metadata.pass_anonymous).toBeUndefined();
    expect(session.custom_fields).toBeUndefined();
    expect(session.customer_email).toBeUndefined();
    expect(session.customer).toBeUndefined();
    expect(session.success_url).toBe(
      'https://2anki.net/pricing?ref=mcp&r=1&paid=1'
    );
    expect(session.cancel_url).toBe(
      `https://2anki.net/pricing#claim_uid=${claim}`
    );
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'checkout_started', user_id: 42 })
    );
  });

  it('keeps the signed-in account over the link', async () => {
    const session = await postPass(
      { claim_uid: createConnectorClaim(42) },
      { owner: 7, email: 'browser@example.com' }
    );

    expect(session.metadata.user_id).toBe('7');
    expect(session.customer_email).toBe('browser@example.com');
  });

  it.each([
    ['a forged token', () => '42.9999999999.AAAAAAAAAAAAAAAAAAAAAA'],
    [
      'an expired token',
      () => createConnectorClaim(42, new Date('2020-01-01T00:00:00Z')),
    ],
  ])('sells an anonymous pass for %s', async (_name, claim) => {
    const session = await postPass({ claim_uid: claim() });

    expect(session.metadata.pass_anonymous).toBe('1');
    expect(session.metadata.user_id).toBeUndefined();
  });

  it('sells an anonymous pass when the account is gone', async () => {
    getById.mockResolvedValue(null);

    const session = await postPass({ claim_uid: createConnectorClaim(42) });

    expect(session.metadata.pass_anonymous).toBe('1');
  });
});
