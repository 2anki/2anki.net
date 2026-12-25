import express from 'express';
import { vi } from 'vitest';

import ImageOcclusionController from '../controllers/ImageOcclusionController';
import { IoDraftController } from '../controllers/IoDraftController';
import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';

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

describe('ImageOcclusionRouter file count limit', () => {
  let probe: Awaited<ReturnType<typeof startProbeServer>>;
  const create = vi.spyOn(ImageOcclusionController.prototype, 'create');
  const uploadImage = vi.spyOn(IoDraftController.prototype, 'uploadImage');

  beforeAll(async () => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    create.mockImplementation(async (req, res) => {
      answerWithReceivedParts(req, res);
    });
    uploadImage.mockImplementation(async (req, res) => {
      answerWithReceivedParts(req, res);
    });
    probe = await startProbeServer(ImageOcclusionRouter());
  });

  afterAll(async () => {
    await probe.close();
    create.mockRestore();
    uploadImage.mockRestore();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    create.mockClear();
    uploadImage.mockClear();
  });

  it('/api/image-occlusion refuses one image past the cap with a 400', async () => {
    const res = await fetch(`${probe.url}/api/image-occlusion`, {
      method: 'POST',
      body: probeForm({
        fileField: 'images',
        fileCount: 21,
        fileName: 'diagram.png',
        fileType: 'image/png',
        fieldCount: 0,
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(create).not.toHaveBeenCalled();
  });
});
