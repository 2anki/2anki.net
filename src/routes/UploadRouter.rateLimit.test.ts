import { vi } from 'vitest';

vi.mock('../data_layer', () => ({
  __esModule: true,
  getDatabase: () => ({}),
}));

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

vi.mock('./middleware/RequireAllowedOrigin', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { __esModule: true, default: passThrough };
});

vi.mock('../controllers/Upload/UploadController', async () => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import UploadRouter from './UploadRouter';
import {
  type ProbeRequest,
  asOwner,
  expectLimitedAfter,
  sendTimes,
  startProbeServer,
} from '../test/rateLimitProbe';

const PER_NETWORK: Array<[string, number, string]> = [
  ['/api/upload/file', 60, 'file'],
  ['/api/upload/google_drive', 10, 'googleDrive'],
];

const PER_ACCOUNT: Array<[string, number, string]> = [
  ['/api/upload/dropbox', 10, 'dropbox'],
  ['/api/upload/jobs/job-1/restart', 10, 'restartJob'],
];

function post(path: string): ProbeRequest {
  return { method: 'POST', path };
}

describe('UploadRouter limits on uploads and job restarts', () => {
  it.each([...PER_NETWORK, ...PER_ACCOUNT])(
    'POST %s answers normally up to %i a minute, then 429',
    async (path, limit, handler) => {
      const server = await startProbeServer(UploadRouter());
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
      const server = await startProbeServer(UploadRouter());
      try {
        await sendTimes(server.url, asOwner(post(path), 1), limit);
        const [other] = await sendTimes(server.url, asOwner(post(path), 2), 1);
        expect(other.status).toBe(429);
      } finally {
        await server.close();
      }
    }
  );

  it.each(PER_ACCOUNT)(
    'POST %s keeps a separate budget for another account',
    async (path, limit, handler) => {
      const server = await startProbeServer(UploadRouter());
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
