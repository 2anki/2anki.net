import { vi } from 'vitest';
import express from 'express';

import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';

const reached = vi.hoisted(() => [] as string[]);

vi.mock('./middleware/RequireAuthentication', () => {
  const middleware = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  };
  return {
    __esModule: true,
    default: middleware,
    OptionalAuthentication: middleware,
  };
});

vi.mock('./middleware/RequireAllowedOrigin', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    res.locals.subscriber = true;
    next();
  },
}));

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

function reachedHandler(name: string) {
  return (req: express.Request, res: express.Response) => {
    reached.push(name);
    answerWithReceivedParts(req, res);
  };
}

vi.mock('../controllers/Upload/UploadController', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      dropbox: reachedHandler('dropbox'),
      googleDrive: reachedHandler('google_drive'),
      retryPdfWithCredential: reachedHandler('retry-with-credential'),
      file: vi.fn(),
      getDropboxUploads: vi.fn(),
      deleteDropboxUpload: vi.fn(),
      getGoogleDriveUploads: vi.fn(),
      deleteGoogleDriveUpload: vi.fn(),
    };
  }),
}));

vi.mock('../controllers/Upload/SaveNativeDeckController', () => ({
  SaveNativeDeckController: vi.fn().mockImplementation(function () {
    return { save: reachedHandler('save') };
  }),
}));

import UploadRouter from './UploadRouter';

const ROUTES = [
  { route: 'dropbox', fileCount: 1, fileName: 'picked.pdf' },
  { route: 'google_drive', fileCount: 1, fileName: 'picked.pdf' },
  { route: 'save', fileCount: 2, fileName: 'deck.apkg' },
  { route: 'retry-with-credential', fileCount: 2, fileName: 'locked.pdf' },
];

describe('UploadRouter file count limit', () => {
  let probe: Awaited<ReturnType<typeof startProbeServer>>;

  beforeAll(async () => {
    probe = await startProbeServer(UploadRouter());
  });

  afterAll(async () => {
    await probe.close();
  });

  beforeEach(() => {
    reached.length = 0;
  });

  it.each(ROUTES)(
    '$route refuses $fileCount file(s) with a 400 before the handler runs',
    async ({ route, fileCount, fileName }) => {
      const res = await fetch(`${probe.url}/api/upload/${route}`, {
        method: 'POST',
        body: probeForm({ fileCount, fileName }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'unknown' });
      expect(reached).toEqual([]);
    }
  );
});
