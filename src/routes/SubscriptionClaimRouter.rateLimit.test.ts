import { vi } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));

vi.mock('./middleware/RequireAuthentication', async () => {
  const { ownerFromTestHeader } = await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: ownerFromTestHeader,
    OptionalAuthentication: ownerFromTestHeader,
  };
});

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../lib/integrations/stripe', () => ({ getStripe: vi.fn(() => ({})) }));

vi.mock('../controllers/SubscriptionClaimController', async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    SubscriptionClaimController: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import SubscriptionClaimRouter from './SubscriptionClaimRouter';
import {
  type ProbeRequest,
  asOwner,
  expectLimitedAfter,
  sendTimes,
  startProbeServer,
} from '../test/rateLimitProbe';

const JSON_HEADERS = { 'content-type': 'application/json' };

function post(path: string): ProbeRequest {
  return { method: 'POST', path, headers: JSON_HEADERS, body: '{}' };
}

const PER_ACCOUNT: Array<[string, number, string]> = [
  ['/api/subscriptions/claim', 10, 'initiate'],
  ['/api/subscriptions/claim/confirm', 10, 'confirm'],
  ['/api/passes/claim/confirm', 10, 'confirmPass'],
];

describe('SubscriptionClaimRouter per-account limit on claim routes', () => {
  it.each(PER_ACCOUNT)(
    'POST %s answers normally up to %i a minute, then 429',
    async (path, limit, handler) => {
      const server = await startProbeServer(SubscriptionClaimRouter());
      try {
        await expectLimitedAfter(server.url, post(path), limit, handler);
      } finally {
        await server.close();
      }
    }
  );

  it.each(PER_ACCOUNT)(
    'POST %s keeps a separate budget for another account',
    async (path, limit, handler) => {
      const server = await startProbeServer(SubscriptionClaimRouter());
      try {
        await sendTimes(server.url, asOwner(post(path), 1), limit + 1);
        const [other] = await sendTimes(server.url, asOwner(post(path), 2), 1);
        expect(other).toEqual({ status: 200, body: { reached: handler } });
      } finally {
        await server.close();
      }
    }
  );

  it('shares one budget across the three claim routes', async () => {
    const server = await startProbeServer(SubscriptionClaimRouter());
    try {
      await sendTimes(server.url, post('/api/subscriptions/claim'), 10);
      const [confirm] = await sendTimes(
        server.url,
        post('/api/passes/claim/confirm'),
        1
      );
      expect(confirm.status).toBe(429);
    } finally {
      await server.close();
    }
  });
});
