import { vi } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('./middleware/RequireAuthentication', async () => {
  const { ownerFromTestHeader } = await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: ownerFromTestHeader,
    OptionalAuthentication: ownerFromTestHeader,
  };
});

vi.mock('../controllers/NotionController', async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import NotionRouter from './NotionRouter';
import {
  type ProbeRequest,
  asOwner,
  expectLimitedAfter,
  sendTimes,
  startProbeServer,
} from '../test/rateLimitProbe';

const JSON_HEADERS = { 'content-type': 'application/json' };

const LIMITED_ROUTES: Array<[string, number, string]> = [
  ['/api/notion/pages', 60, 'search'],
  ['/api/notion/top-level-pages', 60, 'searchTopLevelPages'],
  ['/api/notion/convert/', 30, 'convert'],
];

function post(path: string): ProbeRequest {
  return { method: 'POST', path, headers: JSON_HEADERS, body: '{}' };
}

describe('NotionRouter per-account limits on Notion search and convert', () => {
  it.each(LIMITED_ROUTES)(
    'POST %s answers normally up to %i a minute, then 429',
    async (path, limit, handler) => {
      const server = await startProbeServer(NotionRouter());
      try {
        await expectLimitedAfter(server.url, post(path), limit, handler);
      } finally {
        await server.close();
      }
    }
  );

  it.each(LIMITED_ROUTES)(
    'POST %s keeps a separate budget for another account',
    async (path, limit, handler) => {
      const server = await startProbeServer(NotionRouter());
      try {
        await sendTimes(server.url, asOwner(post(path), 1), limit + 1);
        const [other] = await sendTimes(server.url, asOwner(post(path), 2), 1);
        expect(other).toEqual({ status: 200, body: { reached: handler } });
      } finally {
        await server.close();
      }
    }
  );
});
