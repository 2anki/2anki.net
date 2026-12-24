import { vi } from 'vitest';
import { Request, Response } from 'express';
import ShareController from './ShareController';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import { UNREADABLE_APKG_MESSAGE } from '../services/ApkgPreviewService/extractApkg';
import { buildLegacyApkg } from '../test/fixtures/apkg/buildLegacyCollection';

function mockResponse(locals: Record<string, unknown> = {}): Response {
  const headers: Record<string, string> = {};
  return {
    locals: { owner: null, ...locals },
    setHeader: vi.fn((k: string, v: string) => {
      headers[k] = v;
    }),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    send: vi.fn(),
    once: vi.fn(),
  } as unknown as Response;
}

function makeCreateUseCase(overrides: Record<string, unknown> = {}) {
  return {
    execute: vi.fn().mockResolvedValue({
      token: 'abc-token',
      url: 'https://2anki.net/s/abc-token',
    }),
    ...overrides,
  };
}

function makeResolveUseCase(overrides: Record<string, unknown> = {}) {
  return {
    execute: vi.fn().mockResolvedValue({
      id: 1,
      owner: 42,
      upload_key: 'test.apkg',
      token: 'abc-token',
      created_at: new Date(),
      revoked_at: null,
      view_count: 0,
    }),
    ...overrides,
  };
}

function makeRevokeUseCase(overrides: Record<string, unknown> = {}) {
  return { execute: vi.fn().mockResolvedValue(true), ...overrides };
}

function makeShareService(overrides: Record<string, unknown> = {}) {
  return {
    recordView: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeStorage(overrides: Record<string, unknown> = {}) {
  return {
    getFileContents: vi
      .fn()
      .mockResolvedValue({ Body: Buffer.from('fake-apkg') }),
    ...overrides,
  };
}

function makePreviewService(overrides: Record<string, unknown> = {}) {
  return {
    load: vi.fn().mockResolvedValue({}),
    getMeta: vi.fn().mockReturnValue({ totalCards: 5, decks: [] }),
    getCardsPage: vi
      .fn()
      .mockReturnValue({ cards: [], nextCursor: null, total: 5 }),
    getMediaEntry: vi.fn().mockReturnValue(Buffer.from('media-bytes')),
    ...overrides,
  };
}

function makeDownloadService(overrides: Record<string, unknown> = {}) {
  return {
    getFilename: vi.fn().mockResolvedValue('My Deck'),
    isMissingStoredDeckError: vi.fn().mockReturnValue(false),
    isTooLargeToBuffer: vi.fn().mockResolvedValue(false),
    readableStoredSize: vi.fn().mockResolvedValue(4096),
    ...overrides,
  };
}

function buildController(
  overrides: {
    createUseCase?: unknown;
    resolveUseCase?: unknown;
    revokeUseCase?: unknown;
    shareService?: unknown;
    storage?: unknown;
    previewService?: unknown;
    downloadService?: unknown;
    pinForSharing?: (apkg: Buffer) => Promise<Buffer>;
  } = {}
) {
  return new ShareController(
    (overrides.createUseCase ?? makeCreateUseCase()) as any,
    (overrides.resolveUseCase ?? makeResolveUseCase()) as any,
    (overrides.revokeUseCase ?? makeRevokeUseCase()) as any,
    (overrides.shareService ?? makeShareService()) as any,
    (overrides.storage ?? makeStorage()) as any,
    (overrides.previewService ?? makePreviewService()) as any,
    (overrides.downloadService ?? makeDownloadService()) as any,
    overrides.pinForSharing ?? (async (apkg: Buffer) => apkg)
  );
}

describe('ShareController - POST /api/shares (createShare)', () => {
  it('returns 401 when owner is not set', async () => {
    const controller = buildController();
    const req = { body: { upload_key: 'test.apkg' } } as unknown as Request;
    const res = mockResponse({ owner: null });

    await controller.createShare(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Authentication required',
    });
  });

  it('returns 400 when upload_key is missing', async () => {
    const controller = buildController();
    const req = { body: {} } as unknown as Request;
    const res = mockResponse({ owner: 42 });

    await controller.createShare(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'upload_key is required',
    });
  });

  it('returns token and url on success', async () => {
    const controller = buildController();
    const req = { body: { upload_key: 'test.apkg' } } as unknown as Request;
    const res = mockResponse({ owner: 42 });

    await controller.createShare(req, res);

    expect(res.json).toHaveBeenCalledWith({
      token: 'abc-token',
      url: 'https://2anki.net/s/abc-token',
    });
  });
});

describe('ShareController - GET /api/shares/:token/meta', () => {
  it('returns 404 when token is not found or revoked', async () => {
    const controller = buildController({
      resolveUseCase: makeResolveUseCase({
        execute: vi.fn().mockResolvedValue(null),
      }),
    });
    const req = { params: { token: 'gone-token' } } as unknown as Request;
    const res = mockResponse();

    await controller.getMeta(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      message: 'This link was turned off by the owner.',
    });
  });

  it('records a view and returns meta on active share', async () => {
    const shareService = makeShareService();
    const controller = buildController({ shareService });
    const req = { params: { token: 'abc-token' } } as unknown as Request;
    const res = mockResponse();

    await controller.getMeta(req, res);

    expect(res.json).toHaveBeenCalledWith({ totalCards: 5, decks: [] });
    expect(shareService.recordView).toHaveBeenCalledTimes(1);
  });
});

describe('ShareController - a shared deck whose note types are damaged', () => {
  it('answers 400 with what to do on the meta, cards and media routes', async () => {
    const controller = buildController({
      previewService: new ApkgPreviewService(),
      downloadService: makeDownloadService({
        readStoredBody: vi
          .fn()
          .mockResolvedValue(
            buildLegacyApkg(undefined, { modelsText: '{"1": ' })
          ),
      }),
    });

    for (const route of ['getMeta', 'getCards', 'getMedia'] as const) {
      const res = mockResponse();
      await controller[route](
        {
          params: { token: 'abc-token', name: 'a.png' },
          query: {},
        } as unknown as Request,
        res
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: UNREADABLE_APKG_MESSAGE,
      });
    }
  });

  it('answers 400 with what to do on the meta route when the stored file is not a zip', async () => {
    const controller = buildController({
      previewService: new ApkgPreviewService(),
      downloadService: makeDownloadService({
        readStoredBody: vi.fn().mockResolvedValue(Buffer.from('not a zip')),
      }),
    });
    const res = mockResponse();

    await controller.getMeta(
      { params: { token: 'abc-token' }, query: {} } as unknown as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: UNREADABLE_APKG_MESSAGE });
  });
});

describe('ShareController - GET /api/shares/:token/media/:name', () => {
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'serves a file named a.%s as octet-stream instead of reading Object.prototype',
    async (extension) => {
      const controller = buildController();
      const res = mockResponse();

      await controller.getMedia(
        {
          params: { token: 'abc-token', name: `a.${extension}` },
          query: {},
        } as unknown as Request,
        res
      );

      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/octet-stream'
      );
    }
  );
});

describe('ShareController - GET /api/shares/:token/download', () => {
  it('returns 404 on missing or revoked token', async () => {
    const controller = buildController({
      resolveUseCase: makeResolveUseCase({
        execute: vi.fn().mockResolvedValue(null),
      }),
    });
    const req = { params: { token: 'gone' } } as unknown as Request;
    const res = mockResponse();

    await controller.download(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 200 with Content-Disposition on valid share', async () => {
    const headers: Record<string, string> = {};
    const res = {
      locals: {},
      setHeader: vi.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      send: vi.fn(),
    } as unknown as Response;

    const controller = buildController();
    const req = { params: { token: 'abc-token' } } as unknown as Request;

    await controller.download(req, res);

    expect(res.send).toHaveBeenCalledWith(Buffer.from('fake-apkg'));
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('attachment')
    );
    expect(res.setHeader).toHaveBeenCalledWith('X-Robots-Tag', 'noindex');
  });
});

describe('ShareController - GET /api/shares/:token/download, the copy other people get', () => {
  const sendingResponse = () =>
    ({
      locals: {},
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      send: vi.fn(),
    }) as unknown as Response;

  it('sends the copy whose note types cannot replace the importer style', async () => {
    const pinForSharing = vi.fn().mockResolvedValue(Buffer.from('pinned-apkg'));
    const controller = buildController({ pinForSharing });
    const res = sendingResponse();

    await controller.download(
      { params: { token: 'abc-token' } } as unknown as Request,
      res
    );

    expect(pinForSharing).toHaveBeenCalledWith(Buffer.from('fake-apkg'));
    expect(res.send).toHaveBeenCalledWith(Buffer.from('pinned-apkg'));
  });

  it('still sends the deck when the copy cannot be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const controller = buildController({
      pinForSharing: vi.fn().mockRejectedValue(new Error('python missing')),
    });
    const res = sendingResponse();

    await controller.download(
      { params: { token: 'abc-token' } } as unknown as Request,
      res
    );

    expect(res.send).toHaveBeenCalledWith(Buffer.from('fake-apkg'));
    warn.mockRestore();
  });
});

describe('ShareController - DELETE /api/shares/:token', () => {
  it('returns 401 when owner is missing', async () => {
    const controller = buildController();
    const req = { params: { token: 'abc-token' } } as unknown as Request;
    const res = mockResponse({ owner: null });

    await controller.revokeShare(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('returns 404 when revoke returns false', async () => {
    const controller = buildController({
      revokeUseCase: makeRevokeUseCase({
        execute: vi.fn().mockResolvedValue(false),
      }),
    });
    const req = { params: { token: 'abc-token' } } as unknown as Request;
    const res = mockResponse({ owner: 42 });

    await controller.revokeShare(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 204 on successful revoke', async () => {
    const controller = buildController();
    const req = { params: { token: 'abc-token' } } as unknown as Request;
    const res = mockResponse({ owner: 42 });

    await controller.revokeShare(req, res);

    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.send).toHaveBeenCalled();
  });
});
