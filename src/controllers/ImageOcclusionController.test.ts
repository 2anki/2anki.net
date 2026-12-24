import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

vi.mock('../services/events/eventsSinkInstance', () => {
  const recorded: unknown[] = [];
  return {
    getEventsSink: () => ({
      record: vi.fn((row: unknown) => recorded.push(row)),
    }),
    __recorded: recorded,
  };
});

import ImageOcclusionController from './ImageOcclusionController';
import { CreateImageOcclusionDeckUseCase } from '../usecases/imageOcclusion/CreateImageOcclusionDeckUseCase';
import { ImageLimitError } from '../usecases/imageOcclusion/ImageLimitError';
import * as eventsSinkInstanceMock from '../services/events/eventsSinkInstance';

const INVALID_IMAGE_NAME_MESSAGE =
  "One of these images has a name we can't use as a file name, so rename it first.";

function buildRequest(imageCount: number): express.Request {
  const images = Array.from({ length: imageCount }, (_, i) => ({
    imageName: `img${i}.jpg`,
    header: '',
    rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
  }));
  return {
    body: {
      data: JSON.stringify({ deckName: 'Anatomy', mode: 'hide_all', images }),
    },
    files: [],
  } as unknown as express.Request;
}

function buildResponse() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  return {
    res: {
      status,
      json,
      setHeader: vi.fn(),
      locals: {},
    } as unknown as express.Response,
    status,
    json,
  };
}

describe('ImageOcclusionController.create', () => {
  it('answers the free-tier image cap with a 403 carrying a stable code', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new ImageLimitError(3)),
    } as unknown as CreateImageOcclusionDeckUseCase;
    const controller = new ImageOcclusionController(useCase);
    const { res, status, json } = buildResponse();

    await controller.create(buildRequest(4), res);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      code: 'image_limit',
      message: 'Upgrade to process more than 3 images',
    });
  });

  it('passes the paid flag from res.locals into the use case', async () => {
    const execute = vi.fn().mockRejectedValue(new ImageLimitError(3));
    const controller = new ImageOcclusionController({
      execute,
    } as unknown as CreateImageOcclusionDeckUseCase);
    const { res } = buildResponse();
    (res.locals as Record<string, unknown>).subscriber = true;

    await controller.create(buildRequest(4), res);

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ isPaying: true })
    );
  });

  it.each([
    ['the signed-in owner', '42', 42],
    ['no one when signed out', undefined, null],
  ])('scopes draft images to %s', async (_label, owner, expected) => {
    const execute = vi.fn().mockRejectedValue(new ImageLimitError(3));
    const controller = new ImageOcclusionController({
      execute,
    } as unknown as CreateImageOcclusionDeckUseCase);
    const { res } = buildResponse();
    if (owner != null) {
      (res.locals as Record<string, unknown>).owner = owner;
    }

    await controller.create(buildRequest(4), res);

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: expected })
    );
  });

  it('rethrows errors that carry no HTTP mapping', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('python exploded')),
    } as unknown as CreateImageOcclusionDeckUseCase;
    const controller = new ImageOcclusionController(useCase);
    const { res, status } = buildResponse();

    await expect(controller.create(buildRequest(1), res)).rejects.toThrow(
      'python exploded'
    );
    expect(status).not.toHaveBeenCalledWith(403);
  });

  describe('an image whose name cannot be a file name', () => {
    const DEGENERATE_NAMES = [
      ['two dots', '..'],
      ['one dot', '.'],
      ['an empty name', ''],
      ['a path ending in two dots', 'scans/..'],
      ['a NUL character', 'heart\0.png'],
    ];

    function requestWithUpload(
      imageName: string,
      uploadName: string
    ): express.Request {
      const uploadPath = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'io-name-')),
        'upload'
      );
      fs.writeFileSync(uploadPath, 'png bytes');
      return {
        body: {
          data: JSON.stringify({
            deckName: 'Anatomy',
            mode: 'hide_all',
            images: [
              {
                imageName,
                header: '',
                rects: [{ x: 0, y: 0, w: 10, h: 10, label: '' }],
              },
            ],
          }),
        },
        files: [{ originalname: uploadName, path: uploadPath }],
      } as unknown as express.Request;
    }

    it.each(DEGENERATE_NAMES)(
      'answers 400 for an uploaded file named with %s',
      async (_label, name) => {
        const controller = new ImageOcclusionController(
          new CreateImageOcclusionDeckUseCase()
        );
        const { res, status, json } = buildResponse();

        await controller.create(requestWithUpload('heart.png', name), res);

        expect(status).toHaveBeenCalledWith(400);
        expect(json).toHaveBeenCalledWith({
          code: 'invalid_image_name',
          message: INVALID_IMAGE_NAME_MESSAGE,
        });
      }
    );

    it.each(DEGENERATE_NAMES)(
      'answers 400 for an image entry named with %s',
      async (_label, name) => {
        const controller = new ImageOcclusionController(
          new CreateImageOcclusionDeckUseCase()
        );
        const { res, status, json } = buildResponse();

        await controller.create(requestWithUpload(name, 'heart.png'), res);

        expect(status).toHaveBeenCalledWith(400);
        expect(json).toHaveBeenCalledWith({
          code: 'invalid_image_name',
          message: INVALID_IMAGE_NAME_MESSAGE,
        });
      }
    );
  });

  describe('data field shape', () => {
    function requestWithData(data: string): express.Request {
      return { body: { data }, files: [] } as unknown as express.Request;
    }

    it.each(['null', '[]', '"Anatomy"', '42', '{not json'])(
      'answers %s with the invalid-data 400 and never builds',
      async (data) => {
        const execute = vi.fn();
        const controller = new ImageOcclusionController({
          execute,
        } as unknown as CreateImageOcclusionDeckUseCase);
        const { res, status, json } = buildResponse();

        await controller.create(requestWithData(data), res);

        expect(status).toHaveBeenCalledWith(400);
        expect(json).toHaveBeenCalledWith({
          message: 'Invalid JSON in data field.',
        });
        expect(execute).not.toHaveBeenCalled();
      }
    );

    it('skips image, rect and point entries that are not objects', async () => {
      const execute = vi.fn().mockRejectedValue(new ImageLimitError(3));
      const controller = new ImageOcclusionController({
        execute,
      } as unknown as CreateImageOcclusionDeckUseCase);
      const { res } = buildResponse();
      const data = JSON.stringify({
        deckName: 'Anatomy',
        images: [
          null,
          'img.jpg',
          {
            imageName: 'img0.jpg',
            rects: [
              null,
              7,
              {
                x: 1,
                y: 2,
                w: 3,
                h: 4,
                shape: 'polygon',
                points: [null, { x: 5, y: 6 }],
              },
            ],
          },
        ],
      });

      await controller.create(requestWithData(data), res);

      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({
          images: [
            {
              imageName: 'img0.jpg',
              header: '',
              s3Key: undefined,
              rects: [
                {
                  x: 1,
                  y: 2,
                  w: 3,
                  h: 4,
                  label: '',
                  shape: 'polygon',
                  points: [{ x: 5, y: 6 }],
                },
              ],
            },
          ],
        })
      );
    });

    it('reads a __proto__ key as data, not as the images list', async () => {
      const execute = vi.fn();
      const controller = new ImageOcclusionController({
        execute,
      } as unknown as CreateImageOcclusionDeckUseCase);
      const { res, status, json } = buildResponse();
      const data =
        '{"__proto__":{"images":[{"imageName":"img0.jpg","rects":[]}]}}';

      await controller.create(requestWithData(data), res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        message: 'At least one image is required.',
      });
      expect(execute).not.toHaveBeenCalled();
    });
  });

  describe('usage event', () => {
    function recordedEvents(): Array<Record<string, unknown>> {
      return (
        eventsSinkInstanceMock as unknown as {
          __recorded: Array<Record<string, unknown>>;
        }
      ).__recorded;
    }

    function buildStreamingResponse(owner?: string) {
      const stream = new PassThrough();
      stream.resume();
      Object.assign(stream, { setHeader: vi.fn(), locals: { owner } });
      return stream as unknown as express.Response;
    }

    beforeEach(() => {
      recordedEvents().length = 0;
    });

    it('records image_occlusion_created with the image and occlusion counts', async () => {
      const apkgPath = path.join(os.tmpdir(), `io-test-${Date.now()}.apkg`);
      fs.writeFileSync(apkgPath, 'deck');
      const controller = new ImageOcclusionController({
        execute: vi.fn().mockResolvedValue(apkgPath),
      } as unknown as CreateImageOcclusionDeckUseCase);

      await controller.create(buildRequest(2), buildStreamingResponse('42'));

      expect(recordedEvents()).toEqual([
        expect.objectContaining({
          name: 'image_occlusion_created',
          user_id: 42,
          anonymous_id: null,
          props: { image_count: 2, occlusion_count: 2 },
        }),
      ]);
    });

    it('records a guest build without a user id', async () => {
      const apkgPath = path.join(
        os.tmpdir(),
        `io-test-guest-${Date.now()}.apkg`
      );
      fs.writeFileSync(apkgPath, 'deck');
      const controller = new ImageOcclusionController({
        execute: vi.fn().mockResolvedValue(apkgPath),
      } as unknown as CreateImageOcclusionDeckUseCase);

      await controller.create(buildRequest(1), buildStreamingResponse());

      expect(recordedEvents()).toEqual([
        expect.objectContaining({
          name: 'image_occlusion_created',
          user_id: null,
        }),
      ]);
    });

    it('records a non-numeric owner as no user so it cannot poison the event batch', async () => {
      const apkgPath = path.join(os.tmpdir(), `io-test-nan-${Date.now()}.apkg`);
      fs.writeFileSync(apkgPath, 'deck');
      const controller = new ImageOcclusionController({
        execute: vi.fn().mockResolvedValue(apkgPath),
      } as unknown as CreateImageOcclusionDeckUseCase);

      await controller.create(buildRequest(1), buildStreamingResponse('abc'));

      expect(recordedEvents()).toEqual([
        expect.objectContaining({ user_id: null }),
      ]);
    });

    it('records nothing when the free-tier cap refuses the build', async () => {
      const controller = new ImageOcclusionController({
        execute: vi.fn().mockRejectedValue(new ImageLimitError(3)),
      } as unknown as CreateImageOcclusionDeckUseCase);
      const { res } = buildResponse();

      await controller.create(buildRequest(4), res);

      expect(recordedEvents()).toEqual([]);
    });
  });
});
