import { vi } from 'vitest';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';

// Real Express and real HTTP on a loopback port; the data layer, user lookup,
// Stripe and email are stubs, so nothing leaves the machine. Routes with no
// owner never reach a lookup. The three owner routes run the real handler
// against stubbed services; they are the only ones that exercise the
// subscription sync, and still do not go through the real upload callers or
// the real auth middleware (the owner is set by a test middleware).
vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));
vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));
vi.mock('../../../data_layer/UsersRepository');
vi.mock('../../../services/UsersService');
vi.mock('../../../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
  updateStoreSubscription: vi.fn(),
}));
vi.mock('../../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

import { handleUploadLimitError } from './handleUploadLimitError';
import UsersService from '../../../services/UsersService';
import SubscriptionService from '../../../services/SubscriptionService';
import {
  getStripe,
  updateStoreSubscription,
} from '../../../lib/integrations/stripe';

type Reply = { status: number; location?: string; body: string };

describe('handleUploadLimitError over local HTTP (real Express, stubbed services)', () => {
  let server: http.Server;
  let base: string;
  let unhandled: unknown[];
  let consoleError: ReturnType<typeof vi.spyOn>;
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    const app = express();

    app.get('/limit-normal', (req, res) => {
      handleUploadLimitError(req, res);
    });
    app.get('/limit-card-count', (req, res) => {
      handleUploadLimitError(req, res, new Error('You can only add 100 cards'));
    });
    // The redirect fails before any header is written.
    app.get('/limit-redirect-throws', (req, res) => {
      res.redirect = () => {
        throw new Error('redirect exploded');
      };
      handleUploadLimitError(req, res);
    });
    // Headers already went out: the handler must not write again.
    app.get('/limit-headers-sent', (req, res) => {
      res.status(200).write('already started');
      handleUploadLimitError(req, res).then(() => res.end());
    });
    // Same, and the fallback itself is broken as well.
    app.get('/limit-everything-throws', (req, res) => {
      res.redirect = () => {
        throw new Error('redirect exploded');
      };
      res.status = () => {
        throw new Error('status exploded');
      };
      handleUploadLimitError(req, res);
      setTimeout(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('test-harness-close');
        }
      }, 300);
    });

    // Owner set by a test middleware (no real auth). A user with an active
    // subscription whose sync succeeds: the real response is a redirect to
    // /upload.
    app.get('/limit-owner-synced', (req, res) => {
      res.locals.owner = 'owner-1';
      handleUploadLimitError(req, res);
    });
    // Owner set and the sync succeeds, but the headers already went out: the
    // subscription is written and nothing more is sent.
    app.get('/limit-owner-headers-sent', (req, res) => {
      res.locals.owner = 'owner-1';
      res.status(200).write('already started');
      handleUploadLimitError(req, res).then(() => res.end());
    });
    // Owner set, and the user lookup rejects: before the fix this became an
    // unhandled rejection and the request never got an answer.
    app.get('/limit-owner-lookup-fails', (req, res) => {
      res.locals.owner = 'owner-1';
      handleUploadLimitError(req, res);
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    vi.mocked(updateStoreSubscription).mockReset();
    vi.mocked(getStripe).mockReset();
    vi.mocked(SubscriptionService.findActiveStripeSubscriptions).mockReset();
    (
      UsersService as unknown as { prototype: { getUserById: unknown } }
    ).prototype.getUserById = vi.fn();
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    consoleError.mockRestore();
  });

  function get(path: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = http.get(
        base + path,
        { agent: false, timeout: 2000 },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              location: res.headers.location,
              body,
            })
          );
        }
      );
      req.on('timeout', () => req.destroy(new Error('request hung')));
      req.on('error', reject);
    });
  }

  it('with no owner, answers a real 302 to /limit?kind=file_size', async () => {
    const reply = await get('/limit-normal');
    expect(reply.status).toBe(302);
    expect(reply.location).toBe('/limit?kind=file_size');
  });

  it('with no owner, answers a real 302 to /limit?kind=card_count for the card cap error', async () => {
    const reply = await get('/limit-card-count');
    expect(reply.status).toBe(302);
    expect(reply.location).toBe('/limit?kind=card_count');
  });

  it('with no owner, answers a generic 500 instead of hanging when the redirect throws', async () => {
    const reply = await get('/limit-redirect-throws');
    expect(reply.status).toBe(500);
    expect(reply.body).not.toContain('redirect exploded');
    expect(unhandled).toEqual([]);
  }, 5000);

  it('with no owner, does not write again when the headers are already sent', async () => {
    const reply = await get('/limit-headers-sent');
    expect(reply.status).toBe(200);
    expect(reply.body).toBe('already started');
    expect(unhandled).toEqual([]);
  }, 5000);

  it('with no owner, never rejects when both the redirect and the fallback throw', async () => {
    const reply = await get('/limit-everything-throws');
    // Only the harness timer ends this one; the handler itself stayed silent.
    expect(reply.body).toBe('test-harness-close');
    expect(unhandled).toEqual([]);
  }, 5000);

  it('with a test-set owner and stubbed services whose subscription syncs, answers a real 302 to /upload', async () => {
    (
      UsersService as unknown as {
        prototype: { getUserById: unknown };
      }
    ).prototype.getUserById = vi
      .fn()
      .mockResolvedValue({ id: '1', email: 'user@example.com' });
    vi.mocked(
      SubscriptionService.findActiveStripeSubscriptions
    ).mockResolvedValue([
      { id: 'sub_1', customer: 'cus_1', status: 'active' } as never,
    ]);
    const retrieve = vi.fn().mockResolvedValue({ id: 'cus_1' });
    vi.mocked(getStripe).mockReturnValue({ customers: { retrieve } } as never);

    const reply = await get('/limit-owner-synced');

    expect(reply.status).toBe(302);
    expect(reply.location).toBe('/upload');
    expect(updateStoreSubscription).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  }, 5000);

  it('with a test-set owner and a stubbed user lookup that rejects, answers a real 302 to /limit and nothing is left unhandled', async () => {
    (
      UsersService as unknown as {
        prototype: { getUserById: unknown };
      }
    ).prototype.getUserById = vi
      .fn()
      .mockRejectedValue(new Error('connection terminated'));

    const reply = await get('/limit-owner-lookup-fails');

    expect(reply.status).toBe(302);
    expect(reply.location).toBe('/limit?kind=file_size');
    expect(updateStoreSubscription).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  }, 5000);

  it('with a test-set owner whose sync succeeds but whose headers are already sent, writes the subscription and sends nothing more', async () => {
    (
      UsersService as unknown as {
        prototype: { getUserById: unknown };
      }
    ).prototype.getUserById = vi
      .fn()
      .mockResolvedValue({ id: '1', email: 'user@example.com' });
    vi.mocked(
      SubscriptionService.findActiveStripeSubscriptions
    ).mockResolvedValue([
      { id: 'sub_1', customer: 'cus_1', status: 'active' } as never,
    ]);
    const retrieve = vi.fn().mockResolvedValue({ id: 'cus_1' });
    vi.mocked(getStripe).mockReturnValue({ customers: { retrieve } } as never);

    const reply = await get('/limit-owner-headers-sent');

    expect(reply.status).toBe(200);
    expect(reply.body).toBe('already started');
    expect(updateStoreSubscription).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  }, 5000);
});
