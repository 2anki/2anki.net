import express from 'express';
import { vi } from 'vitest';

import ImageOcclusionController from '../controllers/ImageOcclusionController';
import { IoDraftController } from '../controllers/IoDraftController';
import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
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

const ROUTES = [
  { path: '/api/image-occlusion', fileField: 'images', maxImages: 20 },
  {
    path: '/api/image-occlusion/draft/image',
    fileField: 'image',
    maxImages: 1,
  },
];

describe('ImageOcclusionRouter upload part limits', () => {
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

  const post = (path: string, form: FormData) =>
    fetch(`${probe.url}${path}`, { method: 'POST', body: form });

  it.each(ROUTES)(
    '$path takes every allowed image and form field',
    async ({ path, fileField, maxImages }) => {
      const res = await post(
        path,
        probeForm({
          fileField,
          fileCount: maxImages,
          fileName: 'diagram.png',
          fileType: 'image/png',
          fieldCount: MAX_FORM_FIELDS,
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        files: maxImages,
        fields: MAX_FORM_FIELDS,
      });
    }
  );

  it.each(ROUTES)(
    '$path refuses one form field past the cap before the handler runs',
    async ({ path }) => {
      const res = await post(
        path,
        probeForm({ fieldCount: MAX_FORM_FIELDS + 1 })
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'unknown' });
      expect(create).not.toHaveBeenCalled();
      expect(uploadImage).not.toHaveBeenCalled();
    }
  );
});
