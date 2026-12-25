import { vi } from 'vitest';
import express from 'express';

import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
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
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    res.locals.subscriber = req.headers['x-paying'] === 'yes';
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

interface RouteCase {
  route: string;
  fileName: string | null;
}

const ROUTES: RouteCase[] = [
  { route: 'dropbox', fileName: null },
  { route: 'google_drive', fileName: null },
  { route: 'save', fileName: 'deck.apkg' },
  { route: 'retry-with-credential', fileName: 'locked.pdf' },
];

describe('UploadRouter part limits', () => {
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

  const post = (route: string, form: FormData, paying: boolean) =>
    fetch(`${probe.url}/api/upload/${route}`, {
      method: 'POST',
      headers: { 'x-paying': paying ? 'yes' : 'no' },
      body: form,
    });

  const formFor = ({ fileName }: RouteCase, fieldCount: number) =>
    probeForm({
      fileCount: fileName == null ? 0 : 1,
      fileName: fileName ?? undefined,
      fieldCount,
    });

  const refusedAsUnpaid = (routeCase: RouteCase, paying: boolean) =>
    routeCase.route === 'save' && !paying;

  describe.each([false, true])('paying %s', (paying) => {
    it.each(ROUTES)(
      '$route takes every allowed form field',
      async (routeCase) => {
        const res = await post(
          routeCase.route,
          formFor(routeCase, MAX_FORM_FIELDS),
          paying
        );
        if (refusedAsUnpaid(routeCase, paying)) {
          expect(res.status).toBe(402);
          return;
        }
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          files: routeCase.fileName == null ? 0 : 1,
          fields: MAX_FORM_FIELDS,
        });
      }
    );

    it.each(ROUTES)(
      '$route refuses one form field past the cap before the handler runs',
      async (routeCase) => {
        const res = await post(
          routeCase.route,
          formFor(routeCase, MAX_FORM_FIELDS + 1),
          paying
        );
        expect(reached).toEqual([]);
        if (refusedAsUnpaid(routeCase, paying)) {
          expect(res.status).toBe(402);
          return;
        }
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'unknown' });
      }
    );
  });
});
