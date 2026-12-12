import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockDraftUpdate = vi.hoisted(() => vi.fn());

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
    return { update: mockDraftUpdate };
  }),
}));

vi.mock('../data_layer/NotionRespository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const signedIn = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  };
  return {
    __esModule: true,
    default: signedIn,
    OptionalAuthentication: signedIn,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';

const IMAGE_COUNT = 40;
const RECTS_PER_IMAGE = 50;

const largeDraft = () => ({
  name: 'Anatomy atlas',
  mode: 'hide_one',
  images: Array.from({ length: IMAGE_COUNT }, (_, image) => ({
    s3Key: `io-drafts/42/${image}-0b4f2c8e-7a51-4d0e-9c33-5f1e2a7b6d90.png`,
    imageName: `plate-${image}.png`,
    header: `Plate ${image}: muscles of the upper limb, anterior view`,
    rects: Array.from({ length: RECTS_PER_IMAGE }, (_, rect) => ({
      x: 12.5 + rect,
      y: 40.25 + rect,
      w: 88.75,
      h: 24.5,
      label: `Flexor digitorum superficialis, label ${image}-${rect}`,
    })),
  })),
});

describe('PUT /api/image-occlusion/draft/:id behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(defaultJsonBody());
    app.use(ImageOcclusionRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('saves a draft of 40 images with 50 labelled boxes each', async () => {
    mockDraftUpdate.mockResolvedValue(undefined);
    const res = await fetch(`${baseUrl}/api/image-occlusion/draft/draft-1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(largeDraft()),
    });

    expect(res.status).toBe(200);
    const [id, owner, name, mode, images] = mockDraftUpdate.mock.calls[0];
    expect({ id, owner, name, mode, imageCount: images.length }).toEqual({
      id: 'draft-1',
      owner: 42,
      name: 'Anatomy atlas',
      mode: 'hide_one',
      imageCount: IMAGE_COUNT,
    });
    expect(images[IMAGE_COUNT - 1].rects).toHaveLength(RECTS_PER_IMAGE);
  });
});
