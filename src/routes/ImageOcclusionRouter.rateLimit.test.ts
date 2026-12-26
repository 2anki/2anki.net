import { vi } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('./middleware/RequireAuthentication', async () => {
  const { ownerFromTestHeader } = await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: ownerFromTestHeader,
    OptionalAuthentication: ownerFromTestHeader,
  };
});

vi.mock('../controllers/ImageOcclusionController', async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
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

const PER_NETWORK: Array<[string, number, string]> = [
  ['/api/image-occlusion', 10, 'create'],
];

describe('ImageOcclusionRouter per-network limit on deck creation', () => {
  it.each(PER_NETWORK)(
    'POST %s answers normally up to %i a minute, then 429',
    async (path, limit, handler) => {
      const server = await startProbeServer(ImageOcclusionRouter());
      try {
        await expectLimitedAfter(server.url, post(path), limit, handler);
      } finally {
        await server.close();
      }
    }
  );

  it.each(PER_NETWORK)(
    'POST %s shares one budget across accounts on one network',
    async (path, limit) => {
      const server = await startProbeServer(ImageOcclusionRouter());
      try {
        await sendTimes(server.url, asOwner(post(path), 1), limit);
        const [other] = await sendTimes(server.url, asOwner(post(path), 2), 1);
        expect(other.status).toBe(429);
      } finally {
        await server.close();
      }
    }
  );
});
