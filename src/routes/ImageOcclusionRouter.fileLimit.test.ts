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

  const postImages = (path: string, fileField: string, fileCount: number) =>
    fetch(`${probe.url}${path}`, {
      method: 'POST',
      body: probeForm({
        fileField,
        fileCount,
        fileName: 'diagram.png',
        fileType: 'image/png',
      }),
    });

  it('/api/image-occlusion refuses one image past the cap with a 400', async () => {
    const res = await postImages('/api/image-occlusion', 'images', 21);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(create).not.toHaveBeenCalled();
  });

  it('/api/image-occlusion/draft/image still answers a second image with 415, as before the caps', async () => {
    const res = await postImages(
      '/api/image-occlusion/draft/image',
      'image',
      2
    );
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ code: 'unsupported_format' });
    expect(uploadImage).not.toHaveBeenCalled();
  });
});
