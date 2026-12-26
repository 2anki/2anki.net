import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const mockExecute = vi.fn();
const mockRecord = vi.fn();

vi.mock('./middleware/ipRateLimit', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { ipRateLimit: () => passThrough };
});

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: mockRecord }),
}));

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

vi.mock('../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../usecases/imageOcclusion/PhotoToFlashcardsUseCase', () => ({
  PhotoToFlashcardsUseCase: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../usecases/imageOcclusion/CreateImageOcclusionDeckUseCase', () => ({
  CreateImageOcclusionDeckUseCase: vi.fn().mockImplementation(function () {
    return {
      execute: mockExecute,
    };
  }),
}));

let mockLocals: {
  owner: number | null;
  patreon: boolean;
  subscriber: boolean;
} = { owner: 42, patreon: false, subscriber: false };

// The real middleware reads the session cookie and the subscriptions table;
// here it only has to do what it does on every other route in this router:
// put the resolved paying state onto res.locals before the handler runs.
vi.mock('./middleware/RequireAuthentication', () => {
  const attach = (res: express.Response) => {
    res.locals.owner = mockLocals.owner ?? undefined;
    res.locals.patreon = mockLocals.patreon;
    res.locals.subscriber = mockLocals.subscriber;
  };
  const OptionalAuthentication = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    attach(res);
    next();
  };
  const RequireAuthentication = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (mockLocals.owner == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    attach(res);
    next();
  };
  return {
    __esModule: true,
    default: RequireAuthentication,
    OptionalAuthentication,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';

describe('ImageOcclusionRouter — POST /api/image-occlusion paying gate', () => {
  let server: http.Server;
  let baseUrl: string;
  let apkgPath: string;
  let tmpDir: string | null = null;

  beforeAll(async () => {
    const app = express();
    app.use(ImageOcclusionRouter());
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLocals = { owner: 42, patreon: false, subscriber: false };
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-router-'));
    apkgPath = path.join(tmpDir, 'deck.apkg');
    fs.writeFileSync(apkgPath, 'apkg');
    mockExecute.mockResolvedValue(apkgPath);
  });

  afterEach(() => {
    // Only ever remove the directory this test created — never a fallback
    // like "." if mkdtemp threw before tmpDir was assigned.
    if (tmpDir != null && tmpDir.startsWith(os.tmpdir())) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    tmpDir = null;
  });

  const postDeck = async (imageCount: number) => {
    const form = new FormData();
    form.append(
      'data',
      JSON.stringify({
        deckName: 'Anatomy',
        mode: 'hide_all',
        images: Array.from({ length: imageCount }, (_, index) => ({
          imageName: `page-${index + 1}.png`,
          header: '',
          rects: [{ x: 0, y: 0, w: 10, h: 10 }],
          s3Key: `drafts/page-${index + 1}.png`,
        })),
      })
    );
    const response = await fetch(`${baseUrl}/api/image-occlusion`, {
      method: 'POST',
      body: form,
    });
    // Drain the body so the controller's stream-end unlink has run before
    // afterEach removes the directory.
    await response.arrayBuffer();
    return response;
  };

  it('hands the subscriber flag from the session to the use case', async () => {
    mockLocals = { owner: 42, patreon: false, subscriber: true };

    const response = await postDeck(4);

    expect(response.status).toBe(200);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({ isPaying: true })
    );
  });

  it('records one image_occlusion_created event for the signed-in user', async () => {
    const response = await postDeck(2);

    expect(response.status).toBe(200);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'image_occlusion_created',
        user_id: 42,
        props: { image_count: 2, occlusion_count: 2 },
      })
    );
  });

  it('hands the lifetime flag from the session to the use case', async () => {
    mockLocals = { owner: 42, patreon: true, subscriber: false };

    const response = await postDeck(4);

    expect(response.status).toBe(200);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({ isPaying: true })
    );
  });

  it('keeps the download open to a guest, who stays on the free tier', async () => {
    mockLocals = { owner: null, patreon: false, subscriber: false };

    const response = await postDeck(2);

    expect(response.status).toBe(200);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({ isPaying: false })
    );
  });

  describe('image, box and point entries', () => {
    const validImage = {
      imageName: 'page-1.png',
      header: 'Heart',
      rects: [
        { x: 0, y: 0, w: 10, h: 10, label: 'Aorta' },
        {
          x: 1,
          y: 2,
          w: 3,
          h: 4,
          label: '',
          shape: 'polygon',
          points: [
            { x: 1, y: 2 },
            { x: 4, y: 6 },
          ],
        },
      ],
    };

    const postImages = async (images: unknown) => {
      const form = new FormData();
      form.append(
        'data',
        JSON.stringify({ deckName: 'Anatomy', mode: 'hide_all', images })
      );
      const response = await fetch(`${baseUrl}/api/image-occlusion`, {
        method: 'POST',
        body: form,
      });
      const body: unknown = response.ok
        ? await response.arrayBuffer()
        : await response.json();
      return { status: response.status, body };
    };

    it.each([
      ['null', null],
      ['a string', 'page-2.png'],
      ['a number', 7],
      ['a list', []],
    ])(
      'answers an image entry that is %s with a 400 naming it, and never builds',
      async (_label, entry) => {
        const { status, body } = await postImages([validImage, entry]);

        expect(status).toBe(400);
        expect(body).toEqual({
          code: 'invalid_image_entry',
          message:
            "Image 2 in this request can't be read. Send each image as an object with its imageName and rects.",
        });
        expect(mockExecute).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['null', null],
      ['a number', 7],
      ['a list', [0, 0, 10, 10]],
    ])(
      'answers a box entry that is %s with a 400 naming it, and never builds',
      async (_label, entry) => {
        const { status, body } = await postImages([
          validImage,
          { ...validImage, rects: [validImage.rects[0], entry] },
        ]);

        expect(status).toBe(400);
        expect(body).toEqual({
          code: 'invalid_image_entry',
          message:
            "Box 2 on image 2 can't be read. Send each box as an object with x, y, w, and h.",
        });
        expect(mockExecute).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['null', null],
      ['a string', '1,2'],
      ['a list', [1, 2]],
    ])(
      'answers a polygon point that is %s with a 400 naming it, and never builds',
      async (_label, entry) => {
        const polygon = {
          ...validImage.rects[1],
          points: [{ x: 1, y: 2 }, entry],
        };
        const { status, body } = await postImages([
          { ...validImage, rects: [validImage.rects[0], polygon] },
        ]);

        expect(status).toBe(400);
        expect(body).toEqual({
          code: 'invalid_image_entry',
          message:
            "Point 2 of box 2 on image 1 can't be read. Send each point as an object with x and y.",
        });
        expect(mockExecute).not.toHaveBeenCalled();
      }
    );

    it('builds a deck from well-formed entries with every image, box and point', async () => {
      const { status } = await postImages([
        validImage,
        { imageName: 'page-2.png', rects: [] },
      ]);

      expect(status).toBe(200);
      expect(mockExecute).toHaveBeenCalledWith(
        expect.objectContaining({
          images: [
            {
              imageName: 'page-1.png',
              header: 'Heart',
              s3Key: undefined,
              rects: [
                { x: 0, y: 0, w: 10, h: 10, label: 'Aorta' },
                {
                  x: 1,
                  y: 2,
                  w: 3,
                  h: 4,
                  label: '',
                  shape: 'polygon',
                  points: [
                    { x: 1, y: 2 },
                    { x: 4, y: 6 },
                  ],
                },
              ],
            },
            {
              imageName: 'page-2.png',
              header: '',
              s3Key: undefined,
              rects: [],
            },
          ],
        })
      );
    });

    it('answers an empty images list with the at-least-one-image 400', async () => {
      const { status, body } = await postImages([]);

      expect(status).toBe(400);
      expect(body).toEqual({ message: 'At least one image is required.' });
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });
});
