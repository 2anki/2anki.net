import { vi, type Mock, type Mocked } from 'vitest';
import type express from 'express';

import { PhotoToFlashcardsController } from './PhotoToFlashcardsController';
import type { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { markClaudeApiError } from '../lib/errors/claudeApiError';

function makeRes() {
  const res = {
    locals: { owner: '42' },
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res as unknown as express.Response & {
    status: Mock;
    json: Mock;
  };
}

const body = {
  imageBase64: 'abc',
  mediaType: 'image/jpeg',
  deckName: 'X',
  width: 100,
  height: 100,
};

function controllerRejecting(error: Error) {
  const execute = vi.fn().mockRejectedValue(error);
  const useCase = { execute } as unknown as Mocked<PhotoToFlashcardsUseCase>;
  return new PhotoToFlashcardsController(useCase);
}

function withStatus(message: string, fields: Record<string, unknown>) {
  return Object.assign(new Error(message), fields);
}

describe('PhotoToFlashcardsController upstream status mapping', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([403, 429])(
    'answers a plain Error carrying the Claude marker and status %s with 503 ai_unavailable',
    async (status) => {
      const error = withStatus('upstream said no', { status });
      markClaudeApiError(error);
      const res = makeRes();

      await controllerRejecting(error).create({ body } as express.Request, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        message:
          "Couldn't reach the AI that reads your photo. Try again in a few minutes.",
        code: 'ai_unavailable',
      });
    }
  );

  it('keeps our own unread-photo limit as 429 photo_attempts_limited', async () => {
    const error = withStatus('You have used your unread photo attempts.', {
      status: 429,
      code: 'photo_attempts_limited',
      used: 5,
      limit: 5,
    });
    const res = makeRes();

    await controllerRejecting(error).create({ body } as express.Request, res);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({
      message: 'You have used your unread photo attempts.',
      code: 'photo_attempts_limited',
      used: 5,
      limit: 5,
    });
  });

  it('keeps our own image-too-large refusal as 413', async () => {
    const error = withStatus('Image too large', { status: 413 });
    const res = makeRes();

    await controllerRejecting(error).create({ body } as express.Request, res);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({ message: 'Image too large' });
  });
});
