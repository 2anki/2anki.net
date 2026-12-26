import express from 'express';
import { vi } from 'vitest';

import { MindmapController } from '../controllers/MindmapController';
import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  },
}));

import MindmapRouter from './MindmapRouter';

describe('POST /api/mindmaps/:id/images part limits', () => {
  let probe: Awaited<ReturnType<typeof startProbeServer>>;
  const uploadImage = vi.spyOn(MindmapController.prototype, 'uploadImage');

  beforeAll(async () => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    uploadImage.mockImplementation(async (req, res) => {
      answerWithReceivedParts(req, res);
    });
    probe = await startProbeServer(MindmapRouter());
  });

  afterAll(async () => {
    await probe.close();
    uploadImage.mockRestore();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    uploadImage.mockClear();
  });

  const post = (form: FormData) =>
    fetch(
      `${probe.url}/api/mindmaps/11111111-1111-4111-8111-111111111111/images`,
      {
        method: 'POST',
        body: form,
      }
    );

  it('takes one image and every allowed form field', async () => {
    const res = await post(
      probeForm({
        fileField: 'image',
        fileCount: 1,
        fileName: 'node.png',
        fileType: 'image/png',
        fieldCount: MAX_FORM_FIELDS,
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ files: 1, fields: MAX_FORM_FIELDS });
  });

  it('refuses one form field past the cap before the handler runs', async () => {
    const res = await post(probeForm({ fieldCount: MAX_FORM_FIELDS + 1 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(uploadImage).not.toHaveBeenCalled();
  });
});
