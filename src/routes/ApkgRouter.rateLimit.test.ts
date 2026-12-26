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

vi.mock('./middleware/RequireAllowedOrigin', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { __esModule: true, default: passThrough };
});

vi.mock('../controllers/ApkgController', async (importOriginal) => {
  const { controllerThatAnswersReached } =
    await import('../test/rateLimitProbe');
  return {
    ...(await importOriginal<object>()),
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return controllerThatAnswersReached();
    }),
  };
});

import ApkgRouter from './ApkgRouter';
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
  ['/api/apkg/import', 10, 'importToNotion'],
  ['/api/apkg/upload-1/download-edited', 10, 'downloadEdited'],
];

describe('ApkgRouter per-account limits on apkg import and edited download', () => {
  it.each(PER_ACCOUNT)(
    'POST %s answers normally up to %i a minute, then 429',
    async (path, limit, handler) => {
      const server = await startProbeServer(ApkgRouter());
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
      const server = await startProbeServer(ApkgRouter());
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
