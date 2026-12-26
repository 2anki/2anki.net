import express from 'express';
import { vi } from 'vitest';

import { MindmapController } from '../controllers/MindmapController';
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

describe('POST /api/mindmaps/:id/images file count limit', () => {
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

  it('refuses a second image with a 400 before the handler runs', async () => {
    const res = await fetch(
      `${probe.url}/api/mindmaps/11111111-1111-4111-8111-111111111111/images`,
      {
        method: 'POST',
        body: probeForm({
          fileField: 'image',
          fileCount: 2,
          fileName: 'node.png',
          fileType: 'image/png',
        }),
      }
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(uploadImage).not.toHaveBeenCalled();
  });
});
