import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const seenImageLengths = vi.hoisted((): number[] => []);
const signedIn = vi.hoisted(() => ({ owner: 42 as number | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/IoDraftRepository', () => ({
  IoDraftRepository: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/NotionRespository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase', () => ({
  buildPhotoToFlashcardsUseCase: () => ({}),
}));

vi.mock('../controllers/PhotoToFlashcardsController', () => ({
  PhotoToFlashcardsController: vi.fn().mockImplementation(function () {
    return {
      create: (req: express.Request, res: express.Response) => {
        seenImageLengths.push(req.body.image.length);
        res.status(200).json({ ok: true });
      },
    };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const requireSignIn = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (signedIn.owner == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    res.locals.owner = signedIn.owner;
    next();
  };
  return {
    __esModule: true,
    default: requireSignIn,
    OptionalAuthentication: requireSignIn,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
import {
  PHOTO_TO_DECK_PATH,
  defaultJsonBody,
} from './middleware/jsonBodyLimits';

const TWO_MB_PHOTO = 'A'.repeat(2 * 1024 * 1024);

describe('POST /api/image-occlusion/photo-to-deck behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(ImageOcclusionRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    signedIn.owner = 42;
    seenImageLengths.length = 0;
  });

  const sendPhoto = () =>
    fetch(`${baseUrl}${PHOTO_TO_DECK_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: TWO_MB_PHOTO, mediaType: 'image/jpeg' }),
    });

  it('hands a signed-in 2 MB photo to the handler, parsed', async () => {
    const res = await sendPhoto();
    expect(res.status).toBe(200);
    expect(seenImageLengths).toEqual([TWO_MB_PHOTO.length]);
  });

  it('answers a signed-out 2 MB photo with 401 before reading it', async () => {
    signedIn.owner = null;
    const res = await sendPhoto();
    expect(res.status).toBe(401);
    expect(seenImageLengths).toEqual([]);
  });
});
