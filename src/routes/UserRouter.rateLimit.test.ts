import { vi } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../controllers/UsersControllers', async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import UserRouter from './UserRouter';
import {
  type ProbeRequest,
  expectLimitedAfter,
  sendTimes,
  startProbeServer,
} from '../test/rateLimitProbe';

const JSON_HEADERS = { 'content-type': 'application/json' };

const LIMITED_ROUTES: Array<[string, ProbeRequest, number, string]> = [
  [
    'POST /api/users/register',
    { method: 'POST', path: '/api/users/register', headers: JSON_HEADERS },
    10,
    'register',
  ],
  [
    'POST /auth/apple/native',
    { method: 'POST', path: '/auth/apple/native', headers: JSON_HEADERS },
    10,
    'loginWithAppleNative',
  ],
  [
    'POST /api/users/email-change/confirm',
    {
      method: 'POST',
      path: '/api/users/email-change/confirm',
      headers: JSON_HEADERS,
    },
    10,
    'confirmEmailChange',
  ],
  [
    'GET /api/users/magic/:token',
    { method: 'GET', path: '/api/users/magic/some-token' },
    20,
    'verifyMagicLink',
  ],
  [
    'GET /api/users/verify/:token',
    { method: 'GET', path: '/api/users/verify/some-token' },
    10,
    'verifyEmail',
  ],
  [
    'GET /api/users/r/:id',
    { method: 'GET', path: '/api/users/r/some-token' },
    10,
    'resetPassword',
  ],
];

describe('UserRouter per-network limits on account and token routes', () => {
  it.each(LIMITED_ROUTES)(
    '%s answers normally up to its limit, then 429',
    async (_label, request, limit, handler) => {
      const server = await startProbeServer(UserRouter());
      try {
        await expectLimitedAfter(server.url, request, limit, handler);
      } finally {
        await server.close();
      }
    }
  );

  it('keeps a separate budget per route', async () => {
    const server = await startProbeServer(UserRouter());
    try {
      await sendTimes(server.url, LIMITED_ROUTES[0][1], 11);
      const [other] = await sendTimes(server.url, LIMITED_ROUTES[1][1], 1);
      expect(other).toEqual({
        status: 200,
        body: { reached: 'loginWithAppleNative' },
      });
    } finally {
      await server.close();
    }
  });
});
