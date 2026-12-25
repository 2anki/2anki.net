import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: vi.fn() }),
}));

import ImageOcclusionController from './ImageOcclusionController';
import { CreateImageOcclusionDeckUseCase } from '../usecases/imageOcclusion/CreateImageOcclusionDeckUseCase';

describe('ImageOcclusionController.create with an empty images list', () => {
  it('answers with the at-least-one-image 400 and removes the uploads', async () => {
    const execute = vi.fn();
    const controller = new ImageOcclusionController({
      execute,
    } as unknown as CreateImageOcclusionDeckUseCase);
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const res = {
      status,
      json,
      setHeader: vi.fn(),
      locals: {},
    } as unknown as express.Response;
    const uploadPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'io-empty-')),
      'upload'
    );
    fs.writeFileSync(uploadPath, 'png bytes');
    const req = {
      body: { data: JSON.stringify({ deckName: 'Anatomy', images: [] }) },
      files: [{ originalname: 'img0.jpg', path: uploadPath }],
    } as unknown as express.Request;

    await controller.create(req, res);
    await vi.waitFor(() => expect(fs.existsSync(uploadPath)).toBe(false));

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      message: 'At least one image is required.',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
