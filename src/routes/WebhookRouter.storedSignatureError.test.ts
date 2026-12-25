import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const { mockRecord, mockConstructEvent } = vi.hoisted(() => ({
  mockRecord: vi.fn().mockResolvedValue(undefined),
  mockConstructEvent: vi.fn(),
}));

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    webhooks: { constructEvent: mockConstructEvent },
  }),
}));

vi.mock('../data_layer', () => ({ getDatabase: vi.fn() }));

vi.mock('../data_layer/UserVisibleErrorsRepository', () => ({
  UserVisibleErrorsRepository: vi.fn().mockImplementation(function () {
    return { record: mockRecord };
  }),
}));

async function buildServer() {
  const { default: WebhooksRouter } = await import('./WebhookRouter');
  const app = express();
  app.use(WebhooksRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('WebhookRouter stored signature error', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    mockRecord.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it('masks an email address in the stored signature error message', async () => {
    mockConstructEvent.mockImplementationOnce(() => {
      throw new Error('Signature check failed for buyer@example.com');
    });

    const res = await fetch(`${url}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': 'bad_sig',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(401);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    const { surface, code, context } = mockRecord.mock.calls[0][0] as {
      surface: string;
      code: string;
      context: { message: string };
    };
    expect(surface).toBe('stripe_webhook');
    expect(code).toBe('stripe_webhook_signature_invalid');
    expect(context.message).toContain('<email>');
    expect(context.message).not.toContain('buyer@example.com');
  });
});
