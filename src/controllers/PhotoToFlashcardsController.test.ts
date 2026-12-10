import { vi, type Mock, type Mocked } from 'vitest';
import type express from 'express';

import * as fsMock from 'node:fs';

import { PhotoToFlashcardsController } from './PhotoToFlashcardsController';
import type { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  const mocked = {
    ...actual,
    createReadStream: vi.fn(),
    unlink: vi.fn((_p, cb) => cb?.()),
  };
  return { ...mocked, default: mocked };
});

function makeRes(): express.Response {
  const res = {
    locals: { owner: '42' },
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res as unknown as express.Response;
}

function makeReq(body: Record<string, unknown>): express.Request {
  return { body } as express.Request;
}

function makeUseCase() {
  const execute = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error('boom'), { status: 413 }));
  return { execute } as unknown as Mocked<PhotoToFlashcardsUseCase> & {
    execute: Mock;
  };
}

describe('PhotoToFlashcardsController density forwarding', () => {
  const baseBody = {
    imageBase64: 'abc',
    mediaType: 'image/jpeg',
    deckName: 'X',
    width: 100,
    height: 100,
  };

  it.each(['sparse', 'balanced', 'dense'] as const)(
    'forwards a valid density (%s) to the use case',
    async (density) => {
      const useCase = makeUseCase();
      const controller = new PhotoToFlashcardsController(useCase);
      await controller.create(makeReq({ ...baseBody, density }), makeRes());
      expect(useCase.execute).toHaveBeenCalledWith(
        expect.objectContaining({ density })
      );
    }
  );

  it('defaults to balanced when density is missing', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(makeReq(baseBody), makeRes());
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ density: 'balanced' })
    );
  });

  it('defaults to balanced when density is an unknown string', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(
      makeReq({ ...baseBody, density: 'extra-dense' }),
      makeRes()
    );
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ density: 'balanced' })
    );
  });
});

describe('PhotoToFlashcardsController mode forwarding', () => {
  const baseBody = {
    imageBase64: 'abc',
    mediaType: 'image/jpeg',
    deckName: 'X',
    width: 100,
    height: 100,
  };

  it.each(['generative', 'verbatim'] as const)(
    'forwards a valid mode (%s) to the use case',
    async (mode) => {
      const useCase = makeUseCase();
      const controller = new PhotoToFlashcardsController(useCase);
      await controller.create(makeReq({ ...baseBody, mode }), makeRes());
      expect(useCase.execute).toHaveBeenCalledWith(
        expect.objectContaining({ mode })
      );
    }
  );

  it('defaults to generative when mode is missing', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(makeReq(baseBody), makeRes());
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'generative' })
    );
  });

  it('defaults to generative when mode is an unknown string', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(
      makeReq({ ...baseBody, mode: 'hallucinate' }),
      makeRes()
    );
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'generative' })
    );
  });
});

describe('PhotoToFlashcardsController media type detection', () => {
  function jpegBase64(): string {
    return Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]).toString('base64');
  }

  it('uses the media type detected from the bytes, not the client-declared one', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(
      makeReq({
        imageBase64: jpegBase64(),
        mediaType: 'image/png',
        deckName: 'X',
        width: 100,
        height: 100,
      }),
      makeRes()
    );
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ mediaType: 'image/jpeg' })
    );
  });

  it('falls back to the declared type when the bytes are not a known image', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    await controller.create(
      makeReq({
        imageBase64: 'abc',
        mediaType: 'image/png',
        deckName: 'X',
        width: 100,
        height: 100,
      }),
      makeRes()
    );
    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ mediaType: 'image/png' })
    );
  });

  it('rejects with 400 when neither the bytes nor the declared type are supported', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);
    const res = makeRes();
    await controller.create(
      makeReq({
        imageBase64: 'abc',
        mediaType: 'application/pdf',
        deckName: 'X',
        width: 100,
        height: 100,
      }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(useCase.execute).not.toHaveBeenCalled();
  });
});

describe('PhotoToFlashcardsController unreadable Vision response', () => {
  const baseBody = {
    imageBase64: 'abc',
    mediaType: 'image/jpeg',
    deckName: 'X',
    width: 100,
    height: 100,
  };

  function makeUnreadableUseCase() {
    const execute = vi.fn().mockRejectedValue(
      Object.assign(
        new Error(
          "Couldn't read the cards from this photo. Try a clearer or less dense image."
        ),
        {
          status: 422,
          code: 'unreadable',
        }
      )
    );
    return { execute } as unknown as PhotoToFlashcardsUseCase & {
      execute: Mock;
    };
  }

  it('responds 422 with the use-case message when the Vision JSON cannot be parsed', async () => {
    const controller = new PhotoToFlashcardsController(makeUnreadableUseCase());
    const res = makeRes();
    await controller.create(makeReq(baseBody), res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({
      message:
        "Couldn't read the cards from this photo. Try a clearer or less dense image.",
      code: 'unreadable',
    });
  });

  it('forwards the no_ready_made_questions code so the client can offer Generate cards', async () => {
    const execute = vi
      .fn()
      .mockRejectedValue(
        Object.assign(
          new Error(
            'No ready-made questions found in this photo. Switch to Generate cards to make cards from this content.'
          ),
          { status: 422, code: 'no_ready_made_questions' }
        )
      );
    const useCase = { execute } as unknown as PhotoToFlashcardsUseCase & {
      execute: Mock;
    };
    const controller = new PhotoToFlashcardsController(useCase);
    const res = makeRes();
    await controller.create(makeReq(baseBody), res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'No ready-made questions found in this photo. Switch to Generate cards to make cards from this content.',
      code: 'no_ready_made_questions',
    });
  });

  it('forwards the no_cards_generated code so a readable photo is not called unreadable', async () => {
    const message =
      'Read the photo, but found nothing these settings could turn into cards. Try another card style or mode, or a photo with more to study.';
    const execute = vi.fn().mockRejectedValue(
      Object.assign(new Error(message), {
        status: 422,
        code: 'no_cards_generated',
      })
    );
    const useCase = { execute } as unknown as PhotoToFlashcardsUseCase & {
      execute: Mock;
    };
    const controller = new PhotoToFlashcardsController(useCase);
    const res = makeRes();
    await controller.create(makeReq(baseBody), res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({
      message,
      code: 'no_cards_generated',
    });
  });
});

describe('PhotoToFlashcardsController MCQ headers', () => {
  const baseBody = {
    imageBase64: 'abc',
    mediaType: 'image/jpeg',
    deckName: 'X',
    width: 100,
    height: 100,
  };

  interface StreamMock {
    on: Mock;
    pipe: Mock;
    handlers: Record<string, () => void>;
  }

  function makeStreamMock(): StreamMock {
    const handlers: Record<string, () => void> = {};
    const stream: StreamMock = {
      on: vi.fn((event: string, cb: () => void) => {
        handlers[event] = cb;
        return stream;
      }),
      pipe: vi.fn(),
      handlers,
    };
    return stream;
  }

  it('writes X-MCQ-Count and X-MCQ-Skipped-Count headers from the use case result', async () => {
    const fs = fsMock as unknown as { createReadStream: Mock };
    fs.createReadStream.mockReturnValue(makeStreamMock());

    const useCase = {
      execute: vi.fn().mockResolvedValue({
        apkgPath: '/tmp/out.apkg',
        cardCount: 5,
        estimatedCostUsd: 0.001,
        tileCount: 1,
        mcqCount: 3,
        mcqSkippedCount: 1,
      }),
    } as unknown as PhotoToFlashcardsUseCase;
    const controller = new PhotoToFlashcardsController(useCase);
    const res = makeRes();

    await controller.create(makeReq(baseBody), res);

    expect(res.setHeader).toHaveBeenCalledWith('X-MCQ-Count', '3');
    expect(res.setHeader).toHaveBeenCalledWith('X-MCQ-Skipped-Count', '1');
    expect(res.setHeader).toHaveBeenCalledWith('X-Card-Count', '5');
  });
});

describe('PhotoToFlashcardsController client attribution', () => {
  const baseBody = {
    imageBase64: 'abc',
    mediaType: 'image/jpeg',
    deckName: 'X',
    width: 100,
    height: 100,
  };

  it('names the web app when it declares itself', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);

    await controller.create(makeReq({ ...baseBody, source: 'web' }), makeRes());

    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ usageSurface: 'photo_to_deck_web' })
    );
  });

  // The native app declares its platform since Laer-Smart/2anki.app#84, so
  // iOS and macOS photo-to-deck use leaves the unattributed bucket (#5093).
  it.each([
    ['ios', 'photo_to_deck_ios'],
    ['macos', 'photo_to_deck_macos'],
  ])(
    'names the native app when it declares source=%s',
    async (source, surface) => {
      const useCase = makeUseCase();
      const controller = new PhotoToFlashcardsController(useCase);

      await controller.create(makeReq({ ...baseBody, source }), makeRes());

      expect(useCase.execute).toHaveBeenCalledWith(
        expect.objectContaining({ usageSurface: surface })
      );
    }
  );

  // A client that sends nothing is an older native build or an unknown
  // caller. Labelling it 'unattributed' rather than guessing keeps the number
  // honest and makes the bucket shrink as clients declare themselves.
  it('marks a client that declares nothing as unattributed', async () => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);

    await controller.create(makeReq(baseBody), makeRes());

    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ usageSurface: 'photo_to_deck_unattributed' })
    );
  });

  // An object literal indexed by client input resolves through
  // Object.prototype, so source="toString" would hand a Function to the
  // analytics event. These four names are the reason the allowlist is a Map.
  it.each([
    ['an unknown name', 'desktop'],
    ['a differently cased platform', 'iOS'],
    ['a number', 42],
    ['an object', { web: true }],
    ['an empty string', ''],
    ['toString', 'toString'],
    ['constructor', 'constructor'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['valueOf', 'valueOf'],
    ['__proto__', '__proto__'],
  ])('does not trust %s as a surface name', async (_label, source) => {
    const useCase = makeUseCase();
    const controller = new PhotoToFlashcardsController(useCase);

    await controller.create(makeReq({ ...baseBody, source }), makeRes());

    expect(useCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ usageSurface: 'photo_to_deck_unattributed' })
    );
  });
});
