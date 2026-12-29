import { vi, type Mock, type Mocked } from 'vitest';
import { Request, Response } from 'express';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import ApkgController from './ApkgController';
import DownloadService from '../services/DownloadService';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import PdfRenderService, {
  PdfRenderCrashedError,
  PdfRenderTimeoutError,
} from '../services/PdfRenderService';
import { NotionService } from '../services/NotionService/NotionService';
import JobRepository from '../data_layer/JobRepository';
import ImportApkgToNotionUseCase from '../usecases/apkg/ImportApkgToNotionUseCase';
import type { ServerErrorRecorder } from '../routes/middleware/ErrorCaptureMiddleware';
import ExportApkgToPdfUseCase, {
  CardLimitExceededError,
} from '../usecases/apkg/ExportApkgToPdfUseCase';
import ExportApkgToCsvUseCase, {
  CardLimitExceededError as CsvCardLimitExceededError,
  EmptyDeckError as CsvEmptyDeckError,
} from '../usecases/apkg/ExportApkgToCsvUseCase';
import { track } from '../services/events/track';
import { readFile } from 'node:fs/promises';
import { inspect } from 'node:util';
import { strToU8, zipSync } from 'fflate';
import {
  InvalidApkgError,
  UNREADABLE_APKG_MESSAGE,
} from '../services/ApkgPreviewService/extractApkg';
import {
  buildLegacyApkg,
  buildLegacyCollection,
} from '../test/fixtures/apkg/buildLegacyCollection';
import { ConcurrencyLimiter } from '../lib/rateLimit/ConcurrencyLimiter';
import {
  resetPreviewMemoryLimitsForTesting,
  sharedPreviewLimits,
} from '../services/ApkgPreviewService/previewMemoryLimits';

vi.mock('../usecases/apkg/ImportApkgToNotionUseCase');
vi.mock('../usecases/apkg/ExportApkgToPdfUseCase');
vi.mock('../usecases/apkg/ExportApkgToCsvUseCase', async () => {
  const actual = await vi.importActual<
    typeof import('../usecases/apkg/ExportApkgToCsvUseCase')
  >('../usecases/apkg/ExportApkgToCsvUseCase');
  return {
    __esModule: true,
    default: vi.fn(),
    CardLimitExceededError: actual.CardLimitExceededError,
    EmptyDeckError: actual.EmptyDeckError,
    CSV_FREE_NOTE_LIMIT: actual.CSV_FREE_NOTE_LIMIT,
    CSV_ANONYMOUS_NOTE_LIMIT: actual.CSV_ANONYMOUS_NOTE_LIMIT,
  };
});
vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from('PK\u0003\u0004fake')),
  unlink: vi.fn().mockResolvedValue(undefined),
}));

const trackMock = track as Mock;

function makeRes(locals: Record<string, unknown> = {}): Partial<Response> {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    locals: { owner: 'user-1', ...locals },
  };
}

function makeReq(overrides: Partial<Request> = {}): Partial<Request> {
  return {
    params: {},
    query: {},
    body: { parent_page_id: 'parent-page-1' },
    file: {
      originalname: 'deck.apkg',
      path: '/tmp/deck.apkg',
      fieldname: 'file',
      encoding: '7bit',
      mimetype: 'application/octet-stream',
      size: 1024,
      destination: '/tmp',
      filename: 'deck.apkg',
      buffer: Buffer.from(''),
      stream: null as never,
    },
    ...overrides,
  };
}

function makeAPIResponseError(code: string, status: number): APIResponseError {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, {
    name: 'APIResponseError',
    message: `notion internal detail for ${code}`,
    code,
    status,
  });
  return err;
}

function makeController(
  recordServerError?: ServerErrorRecorder,
  previewConcurrency?: ConcurrencyLimiter
) {
  const downloadService = {
    getFileBody: vi.fn(),
    isMissingStoredDeckError: vi.fn().mockReturnValue(false),
  } as unknown as DownloadService;
  const previewService = {
    parse: vi.fn(),
    getMeta: vi.fn(),
    getCardsPage: vi.fn(),
    getMediaEntry: vi.fn(),
  } as unknown as ApkgPreviewService;
  const pdfRenderService = {} as PdfRenderService;
  const notionService = {
    getNotionAPI: vi.fn().mockResolvedValue({
      createPage: vi.fn().mockResolvedValue({ id: 'page-1' }),
      appendBlocks: vi.fn().mockResolvedValue({}),
      getPage: vi.fn().mockResolvedValue({ url: 'https://notion.so/p' }),
    }),
  } as unknown as NotionService;
  const jobRepository = {
    countJobsByType: vi.fn().mockResolvedValue(0),
    create: vi.fn().mockResolvedValue(undefined),
    updateJobStatus: vi.fn().mockResolvedValue({}),
    findJobById: vi.fn(),
  } as unknown as JobRepository;

  return new ApkgController(
    downloadService,
    previewService,
    pdfRenderService,
    notionService,
    jobRepository,
    recordServerError,
    previewConcurrency
  );
}

vi.mock('../usecases/apkg/PackEditedApkgUseCase');
import PackEditedApkgUseCase from '../usecases/apkg/PackEditedApkgUseCase';

function makeEditedDownloadController(storedBody: Buffer | undefined) {
  const downloadService = {
    findStoredKey: vi.fn().mockResolvedValue('stored/user-1/deck.apkg'),
    storedDeckSource: vi.fn(() => ({
      storedSize: async () => 4096,
      read: async () => storedBody,
    })),
    isMissingStoredDeckError: vi.fn().mockReturnValue(false),
  };
  const controller = new ApkgController(
    downloadService as unknown as DownloadService,
    new ApkgPreviewService()
  );
  return { controller, downloadService };
}

function makeSendableRes(): Response {
  const res = makeRes() as Response;
  (res as unknown as Record<string, Mock>).setHeader = vi.fn();
  (res as unknown as Record<string, Mock>).send = vi.fn();
  (res as unknown as Record<string, Mock>).once = vi.fn();
  (res as unknown as Record<string, Mock>).json = vi.fn().mockReturnThis();
  return res;
}

describe('ApkgController.downloadEdited', () => {
  let executeMock: Mock;

  beforeEach(() => {
    resetPreviewMemoryLimitsForTesting();
    executeMock = vi.fn().mockResolvedValue({
      buffer: Buffer.from('fake-apkg'),
      filename: 'deck-edited.apkg',
    });
    (PackEditedApkgUseCase as Mock).mockImplementation(function () {
      return {
        execute: executeMock,
      };
    });
  });

  it('answers 400 with what to do when the stored deck cannot be read', async () => {
    executeMock.mockRejectedValueOnce(
      new InvalidApkgError(UNREADABLE_APKG_MESSAGE)
    );
    const { controller } = makeEditedDownloadController(
      Buffer.from('stored-deck')
    );
    const res = makeSendableRes();

    await controller.downloadEdited(
      makeReq({ params: { key: 'deck.apkg' }, body: { edits: [] } }) as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: UNREADABLE_APKG_MESSAGE,
    });
  });

  it('returns 400 when key is not an .apkg', async () => {
    const controller = makeController();
    const req = makeReq({
      params: { key: 'notanapkg.zip' },
      body: { edits: [] },
    }) as Request;
    const res = makeRes() as Response;
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when edits is not an array', async () => {
    const controller = makeController();
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: 'invalid' },
    }) as Request;
    const res = makeRes() as Response;
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 404 when the owner has no such upload', async () => {
    const { controller, downloadService } =
      makeEditedDownloadController(undefined);
    downloadService.findStoredKey.mockResolvedValue(null);
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [] },
    }) as Request;
    const res = makeSendableRes();
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(downloadService.storedDeckSource).not.toHaveBeenCalled();
  });

  it('returns 404 when storage has no body for the upload', async () => {
    const { controller } = makeEditedDownloadController(undefined);
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [] },
    }) as Request;
    const res = makeSendableRes();
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('sends the .apkg buffer when edits are valid', async () => {
    const stored = Buffer.from('stored-apkg');
    const { controller } = makeEditedDownloadController(stored);
    const res = makeSendableRes();
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [{ cardId: 100, deleted: true }] },
    }) as Request;
    await controller.downloadEdited(req, res);
    expect(executeMock).toHaveBeenCalledWith({
      sourceBytes: stored,
      filename: 'deck.apkg',
      edits: [{ cardId: 100, deleted: true }],
    });
    expect((res as unknown as Record<string, Mock>).send).toHaveBeenCalledWith(
      Buffer.from('fake-apkg')
    );
    expect(sharedPreviewLimits().coldLoads.inUse).toBe(0);
  });

  it('refuses the positional edits an older page sends, before reading the deck', async () => {
    const { controller, downloadService } = makeEditedDownloadController(
      Buffer.from('x')
    );
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [{ cardIndex: 0, front: 'edited' }] },
    }) as Request;
    const res = makeSendableRes();
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'This preview is out of date. Reload the page and make your edits again.',
    });
    expect(downloadService.findStoredKey).not.toHaveBeenCalled();
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('downloads without the suspend flag a page loaded before its removal still sends', async () => {
    const stored = Buffer.from('stored-apkg');
    const { controller } = makeEditedDownloadController(stored);
    const res = makeSendableRes();
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: {
        edits: [
          { cardId: 100, suspended: true },
          { cardId: 101, deleted: true, suspended: true },
        ],
      },
    }) as Request;
    await controller.downloadEdited(req, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(executeMock).toHaveBeenCalledWith({
      sourceBytes: stored,
      filename: 'deck.apkg',
      edits: [{ cardId: 100 }, { cardId: 101, deleted: true }],
    });
    expect((res as unknown as Record<string, Mock>).send).toHaveBeenCalledWith(
      Buffer.from('fake-apkg')
    );
  });

  it('refuses an edit with a field value that is not text', async () => {
    const { controller } = makeEditedDownloadController(Buffer.from('x'));
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [{ cardId: 100, fields: [{ index: 0, value: 7 }] }] },
    }) as Request;
    const res = makeSendableRes();
    await controller.downloadEdited(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('logs the format and what the download changed', async () => {
    executeMock.mockResolvedValue({
      buffer: Buffer.from('fake-apkg'),
      filename: 'deck-edited.apkg',
      collectionName: 'collection.anki2',
      notesUpdated: 2,
      cardsDeleted: 3,
      editsRefused: 1,
      notesRemoved: 2,
      emptyClozeCardsRemoved: 4,
    });
    const { controller } = makeEditedDownloadController(Buffer.from('x'));
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [] },
    }) as Request;
    await controller.downloadEdited(req, makeSendableRes());
    const logged = infoSpy.mock.calls.map((call) => call[0]);
    infoSpy.mockRestore();
    expect(logged).toContain(
      'APKG edited download packed: collection.anki2, notes updated: 2, cards deleted: 3, notes removed: 2, empty cloze cards removed: 4, edits refused: 1'
    );
  });

  it.each([
    { outcome: 'every edit applied', refused: 0, updated: 2, deleted: 1 },
    { outcome: 'some edits refused', refused: 1, updated: 1, deleted: 0 },
    { outcome: 'every edit refused', refused: 2, updated: 0, deleted: 0 },
  ])(
    'tells the caller how many edits were applied and refused when $outcome',
    async ({ refused, updated, deleted }) => {
      executeMock.mockResolvedValue({
        buffer: Buffer.from('fake-apkg'),
        filename: 'deck-edited.apkg',
        collectionName: 'collection.anki2',
        notesUpdated: updated,
        cardsDeleted: deleted,
        editsRefused: refused,
        notesRemoved: 0,
        emptyClozeCardsRemoved: 0,
      });
      const { controller } = makeEditedDownloadController(Buffer.from('x'));
      const res = makeSendableRes();
      await controller.downloadEdited(
        makeReq({
          params: { key: 'deck.apkg' },
          body: { edits: [{ cardId: 100, deleted: true }] },
        }) as Request,
        res
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        'X-Edits-Refused',
        String(refused)
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        'X-Edits-Applied',
        String(updated + deleted)
      );
      expect(res.status).not.toHaveBeenCalled();
      expect(
        (res as unknown as Record<string, Mock>).send
      ).toHaveBeenCalledWith(Buffer.from('fake-apkg'));
    }
  );

  it('gives back its place under the shared limit when the repack fails', async () => {
    executeMock.mockRejectedValue(new Error('repack failed'));
    const { controller } = makeEditedDownloadController(Buffer.from('x'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeSendableRes();
    const req = makeReq({
      params: { key: 'deck.apkg' },
      body: { edits: [] },
    }) as Request;
    await controller.downloadEdited(req, res);
    errorSpy.mockRestore();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(sharedPreviewLimits().coldLoads.inUse).toBe(0);
  });
});

describe('ApkgController preview of a deck whose note types are damaged', () => {
  beforeEach(() => {
    resetPreviewMemoryLimitsForTesting();
  });

  it.each(['getMeta', 'getCards', 'getMedia'] as const)(
    'answers 400 with what to do on %s instead of a server error',
    async (route) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { controller } = makeEditedDownloadController(
        buildLegacyApkg(undefined, { modelsText: '{"1": ' })
      );
      const res = makeSendableRes();

      await controller[route](
        makeReq({ params: { key: 'deck.apkg', name: 'a.png' } }) as Request,
        res
      );
      const logged = errorSpy.mock.calls.length;
      errorSpy.mockRestore();

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: UNREADABLE_APKG_MESSAGE,
      });
      expect(logged).toBe(0);
    }
  );
});

describe('ApkgController.getMedia', () => {
  beforeEach(() => {
    resetPreviewMemoryLimitsForTesting();
  });

  it.each(['constructor', '__proto__', 'Constructor', '__PROTO__'])(
    'serves a file named a.%s as octet-stream instead of reading Object.prototype',
    async (extension) => {
      const name = `a.${extension}`;
      const apkg = Buffer.from(
        zipSync({
          'collection.anki2': new Uint8Array(buildLegacyCollection()),
          media: strToU8(JSON.stringify({ '0': name })),
          '0': strToU8('bytes'),
        })
      );
      const { controller } = makeEditedDownloadController(apkg);
      const res = makeSendableRes();

      await controller.getMedia(
        makeReq({ params: { key: 'deck.apkg', name } }) as Request,
        res
      );

      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'application/octet-stream'
      );
    }
  );
});

describe('ApkgController.importToNotion', () => {
  let executeMock: Mock;

  beforeEach(() => {
    executeMock = vi.fn().mockResolvedValue(undefined);
    (ImportApkgToNotionUseCase as Mock).mockImplementation(function () {
      return {
        execute: executeMock,
      };
    });
  });

  it('allows a free user to start an import with maxNotes=1000', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeRes({ patreon: false, subscriber: false }) as Response;

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(202);
    const executeCall = executeMock.mock.calls[0];
    expect(executeCall[5]).toMatchObject({ isPaying: false, maxNotes: 1000 });
  });

  it('gives a paying user maxNotes=10000', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeRes({ patreon: true, subscriber: false }) as Response;

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(202);
    const executeCall = executeMock.mock.calls[0];
    expect(executeCall[5]).toMatchObject({ isPaying: true, maxNotes: 10000 });
  });

  it('gives a subscriber user maxNotes=10000', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeRes({ patreon: false, subscriber: true }) as Response;

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(202);
    const executeCall = executeMock.mock.calls[0];
    expect(executeCall[5]).toMatchObject({ isPaying: true, maxNotes: 10000 });
  });

  it('hands the import its job number so a shutdown log can name it', async () => {
    const controller = makeController();
    const jobRepository = controller['jobRepository'] as Mocked<JobRepository>;
    (jobRepository.create as Mock).mockResolvedValue({ id: 77 });
    const req = makeReq() as Request;
    const res = makeRes({ patreon: false, subscriber: false }) as Response;

    await controller.importToNotion(req, res);

    expect(executeMock.mock.calls[0][5]).toMatchObject({ jobRowId: 77 });
  });

  it('returns 400 when the user has no accessible Notion pages', async () => {
    const controller = makeController();
    const notionService = controller['notionService'] as Mocked<NotionService>;
    (notionService.getNotionAPI as Mock).mockResolvedValue({
      searchTopLevelPages: vi.fn().mockResolvedValue({ results: [] }),
      createPage: vi.fn(),
    });
    const req = makeReq({ body: {} }) as Request;
    const res = makeRes({ patreon: false, subscriber: false }) as Response;

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'No Notion pages available. Share at least one page with 2anki to use quick import.',
    });
  });

  it('returns 401 notion_unauthorized when Notion rejects the search as Unauthorized', async () => {
    const controller = makeController();
    const notionService = controller['notionService'] as Mocked<NotionService>;
    (notionService.getNotionAPI as Mock).mockResolvedValue({
      searchTopLevelPages: vi
        .fn()
        .mockRejectedValue(
          makeAPIResponseError(APIErrorCode.Unauthorized, 401)
        ),
      createPage: vi.fn(),
    });
    const req = makeReq({ body: {} }) as Request;
    const res = makeRes({ patreon: false, subscriber: false }) as Response;
    (res.json as Mock).mockReturnThis();
    (res as unknown as Record<string, Mock>).send = vi.fn();

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'notion_unauthorized' })
    );
  });

  it('returns 500 when an unexpected error occurs while starting the import', async () => {
    const controller = makeController();
    const notionService = controller['notionService'] as Mocked<NotionService>;
    (notionService.getNotionAPI as Mock).mockRejectedValue(new Error('boom'));
    const req = makeReq({ body: {} }) as Request;
    const res = makeRes({ patreon: false, subscriber: false }) as Response;

    await controller.importToNotion(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Import failed to start.',
    });
  });

  it('hands the import the request id so its log lines can name the request', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeRes({ requestId: 'req-9b2c' }) as Response;

    await controller.importToNotion(req, res);

    expect(executeMock.mock.calls[0][5]).toMatchObject({
      requestId: 'req-9b2c',
    });
  });

  it('logs an import that fails to start by its request, with the error class and code but not the Notion page id', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pageId = '1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6';
    const controller = makeController();
    const notionService = controller['notionService'] as Mocked<NotionService>;
    (notionService.getNotionAPI as Mock).mockRejectedValue(
      Object.assign(new Error(`Request to page ${pageId} timed out`), {
        name: 'RequestTimeoutError',
        code: 'notionhq_client_request_timeout',
      })
    );
    const req = makeReq({ body: {} }) as Request;
    const res = makeRes({ requestId: 'req-9b2c' }) as Response;

    await controller.importToNotion(req, res);
    const calls = errorSpy.mock.calls;
    errorSpy.mockRestore();

    expect(calls).toEqual([
      [
        '[apkg-import] request=req-9b2c start failed',
        {
          error: expect.objectContaining({
            name: 'RequestTimeoutError',
            code: 'notionhq_client_request_timeout',
          }),
        },
      ],
    ]);
    expect(JSON.stringify(calls)).not.toContain(pageId);
  });

  it.each([
    ['a dashed page id', '1a2b3c4d-5e6f-47a8-b9c0-d1e2f3a4b5c6'],
    ['an undashed page id', '1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6'],
  ])(
    'logs a Notion error that stops an import from starting by its request, with the class and code but not %s',
    async (_label, pageId) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const notionError = new APIResponseError({
        code: APIErrorCode.ObjectNotFound,
        status: 404,
        message: `Could not find page with ID: ${pageId}.`,
        headers: {},
        rawBodyText: `{"object":"error","message":"Could not find page with ID: ${pageId}."}`,
        additional_data: undefined,
        request_id: 'notion-req-1',
      });
      const controller = makeController();
      const notionService = controller[
        'notionService'
      ] as Mocked<NotionService>;
      (notionService.getNotionAPI as Mock).mockResolvedValue({
        searchTopLevelPages: vi.fn().mockRejectedValue(notionError),
        createPage: vi.fn(),
      });
      const req = makeReq({ body: {} }) as Request;
      const res = makeRes({ requestId: 'req-4f1e' }) as Response;
      (res.json as Mock).mockReturnThis();
      (res as unknown as Record<string, Mock>).send = vi.fn();

      await controller.importToNotion(req, res);
      const calls = errorSpy.mock.calls;
      errorSpy.mockRestore();

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'notion_object_not_found' })
      );
      expect(calls).toEqual([
        [
          '[apkg-import] request=req-4f1e start failed',
          {
            error: expect.objectContaining({
              name: 'APIResponseError',
              code: APIErrorCode.ObjectNotFound,
            }),
          },
        ],
      ]);
      expect(inspect(calls, { depth: null })).not.toContain(pageId);
    }
  );

  it('logs only the code when Notion says the connection is no longer valid at import start', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const controller = makeController();
    const notionService = controller['notionService'] as Mocked<NotionService>;
    (notionService.getNotionAPI as Mock).mockResolvedValue({
      searchTopLevelPages: vi
        .fn()
        .mockRejectedValue(
          makeAPIResponseError(APIErrorCode.Unauthorized, 401)
        ),
      createPage: vi.fn(),
    });
    const req = makeReq({ body: {} }) as Request;
    const res = makeRes({ requestId: 'req-4f1e' }) as Response;
    (res.json as Mock).mockReturnThis();
    (res as unknown as Record<string, Mock>).send = vi.fn();

    await controller.importToNotion(req, res);
    const errorCalls = errorSpy.mock.calls;
    const infoCalls = infoSpy.mock.calls;
    errorSpy.mockRestore();
    infoSpy.mockRestore();

    expect(errorCalls).toEqual([]);
    expect(infoCalls).toEqual([
      ['[notion] expected user error', APIErrorCode.Unauthorized],
    ]);
  });
});

describe('ApkgController preview of an upload that is not a zip', () => {
  beforeEach(() => {
    resetPreviewMemoryLimitsForTesting();
  });

  it('answers 400 with what to do on getMeta', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { controller } = makeEditedDownloadController(
      Buffer.from('not a zip')
    );
    const res = makeSendableRes();

    await controller.getMeta(
      makeReq({ params: { key: 'deck.apkg' } }) as Request,
      res
    );
    const logged = errorSpy.mock.calls.length;
    errorSpy.mockRestore();

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: UNREADABLE_APKG_MESSAGE });
    expect(logged).toBe(0);
  });
});

describe('ApkgController PDF tools fed a deck whose note types are damaged', () => {
  beforeEach(async () => {
    resetPreviewMemoryLimitsForTesting();
    const actual = await vi.importActual<
      typeof import('../usecases/apkg/ExportApkgToPdfUseCase')
    >('../usecases/apkg/ExportApkgToPdfUseCase');
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function (
      previewService: ApkgPreviewService,
      pdfRenderService: PdfRenderService
    ) {
      return new actual.default(previewService, pdfRenderService);
    });
    (readFile as Mock).mockResolvedValueOnce(
      buildLegacyApkg(undefined, { modelsText: '{"1": ' })
    );
  });

  function makeRealPreviewController() {
    return new ApkgController(
      {} as DownloadService,
      new ApkgPreviewService(),
      {} as PdfRenderService
    );
  }

  it.each(['exportPdf', 'previewPdf'] as const)(
    'answers 400 with what to do on %s',
    async (route) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = makeSendableRes();

      await makeRealPreviewController()[route](
        makeReq({ body: {} }) as Request,
        res
      );
      const logged = errorSpy.mock.calls.length;
      errorSpy.mockRestore();

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: UNREADABLE_APKG_MESSAGE,
      });
      expect(logged).toBe(0);
    }
  );
});

describe('ApkgController.exportPdf — pdf_print_options_used event', () => {
  beforeEach(() => {
    trackMock.mockClear();
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          pdf: Buffer.from('fake-pdf'),
          deckName: 'deck',
          cardCount: 1,
        }),
      };
    });
  });

  function makePdfRes(locals: Record<string, unknown> = {}): Response {
    const res = makeRes(locals) as Partial<Response> & {
      setHeader?: Mock;
      send?: Mock;
    };
    res.setHeader = vi.fn();
    res.send = vi.fn();
    return res as Response;
  }

  it('answers 400 with what to do when the upload is not a zip at all', async () => {
    // extractApkg wraps yauzl's "End of central directory…" for a renamed
    // PDF/HTML; this used to fall through to a logged 500 (prod, 2026-08-27).
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(
            new InvalidApkgError(
              'End of central directory record signature not found. Either not a zip file, or file is truncated.'
            )
          ),
      };
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: UNREADABLE_APKG_MESSAGE,
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('answers 400 with a too-large message when the PDF render times out', async () => {
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new PdfRenderTimeoutError()),
      };
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'This deck is too large to turn into a PDF in time. Split it into smaller decks in Anki and print them one at a time.',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('answers 400 with split-the-deck advice when the browser crashes mid-render', async () => {
    // Prod: TargetCloseError from Page.setDocumentContent on a large image deck
    // was answered as a generic 500 "PDF generation failed."
    const cause = Object.assign(
      new Error('Protocol error (Page.setDocumentContent): Target closed'),
      { name: 'TargetCloseError' }
    );
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new PdfRenderCrashedError(cause)),
      };
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'This deck is too big to print in one go. Split it into smaller decks in Anki and print them one at a time.',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('keeps the generic 500 for errors it does not recognise', async () => {
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('something unexpected')),
      };
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'PDF generation failed.',
    });
    errorSpy.mockRestore();
  });

  it('tracks pdf_render_timed_out for the owner when the render times out', async () => {
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new PdfRenderTimeoutError()),
      };
    });
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(trackMock).toHaveBeenCalledWith('pdf_render_timed_out', {
      userId: 42,
    });
  });

  it('fires the event with all four booleans false when every option is default', async () => {
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith('pdf_print_options_used', {
      userId: 42,
      props: {
        backgroundColor: false,
        paperSize: false,
        orientation: false,
        margins: false,
      },
    });
  });

  it('flags backgroundColor true when the user picks a non-default color', async () => {
    const controller = makeController();
    const req = makeReq({ body: { backgroundColor: '#ff0000' } }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith('pdf_print_options_used', {
      userId: 42,
      props: {
        backgroundColor: true,
        paperSize: false,
        orientation: false,
        margins: false,
      },
    });
  });

  it('flags paperSize true when the user picks a non-default size', async () => {
    const controller = makeController();
    const req = makeReq({ body: { paperSize: 'Letter' } }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith('pdf_print_options_used', {
      userId: 42,
      props: {
        backgroundColor: false,
        paperSize: true,
        orientation: false,
        margins: false,
      },
    });
  });

  it('flags orientation true when the user picks landscape', async () => {
    const controller = makeController();
    const req = makeReq({ body: { orientation: 'landscape' } }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith('pdf_print_options_used', {
      userId: 42,
      props: {
        backgroundColor: false,
        paperSize: false,
        orientation: true,
        margins: false,
      },
    });
  });

  it('flags margins true when the user picks a non-default margin', async () => {
    const controller = makeController();
    const req = makeReq({ body: { margins: 'wide' } }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith('pdf_print_options_used', {
      userId: 42,
      props: {
        backgroundColor: false,
        paperSize: false,
        orientation: false,
        margins: true,
      },
    });
  });

  it('falls back to null userId when res.locals.owner is missing', async () => {
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes();

    await controller.exportPdf(req, res);

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'pdf_print_options_used')
    ).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith(
      'pdf_print_options_used',
      expect.objectContaining({ userId: null })
    );
  });

  it('names the PDF after a non-ASCII deck file without mangling it', async () => {
    const controller = makeController();
    const req = makeReq({ body: {} }) as Request;
    req.file = {
      ...req.file,
      originalname: 'PEDİATRİ "1".apkg',
    } as Express.Multer.File;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    const disposition = (res.setHeader as Mock).mock.calls.find(
      ([name]) => name === 'Content-Disposition'
    )?.[1] as string;
    expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(
      'PEDİATRİ _1_.pdf'
    );
  });

  describe('decks that arrive in a zip', () => {
    const deck = Buffer.from(
      zipSync({ 'collection.anki2': strToU8('sqlite'), media: strToU8('{}') })
    );

    function pdfReqFor(
      originalname: string,
      body: Record<string, unknown> = {}
    ) {
      const req = makeReq({ body }) as Request;
      req.file = { ...req.file, originalname } as Express.Multer.File;
      return req;
    }

    function useCaseInput(): Buffer {
      const results = (ExportApkgToPdfUseCase as Mock).mock.results;
      const instance = results[results.length - 1]?.value as { execute: Mock };
      return instance.execute.mock.calls[0][0] as Buffer;
    }

    it('prints a deck that was saved with a .zip name', async () => {
      vi.mocked(readFile).mockResolvedValueOnce(deck);
      const res = makePdfRes({ owner: 42 });

      await makeController().exportPdf(pdfReqFor('Biology.zip'), res);

      expect(useCaseInput().equals(deck)).toBe(true);
      const disposition = (res.setHeader as Mock).mock.calls.find(
        ([name]) => name === 'Content-Disposition'
      )?.[1] as string;
      expect(disposition).toContain('Biology.pdf');
    });

    it('prints the one deck inside a zip of other files, named after that deck', async () => {
      vi.mocked(readFile).mockResolvedValueOnce(
        Buffer.from(
          zipSync({
            'readme.txt': strToU8('hi'),
            'export/Chemistry.apkg': deck,
          })
        )
      );
      const res = makePdfRes({ owner: 42 });

      await makeController().exportPdf(pdfReqFor('download.zip'), res);

      expect(useCaseInput().equals(deck)).toBe(true);
      const disposition = (res.setHeader as Mock).mock.calls.find(
        ([name]) => name === 'Content-Disposition'
      )?.[1] as string;
      expect(disposition).toContain('Chemistry.pdf');
    });

    it('asks which deck to print when the zip holds several, without a 200', async () => {
      vi.mocked(readFile).mockResolvedValueOnce(
        Buffer.from(zipSync({ 'One.apkg': deck, 'Two.apkg': deck }))
      );
      const res = makePdfRes({ owner: 42 });

      await makeController().exportPdf(pdfReqFor('decks.zip'), res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'choose_deck',
          decks: ['One.apkg', 'Two.apkg'],
        })
      );
      expect(trackMock).toHaveBeenCalledWith('deck_upload_resolved', {
        userId: 42,
        props: { shape: 'zip_many_decks', tool: 'print' },
      });
    });

    it('prints the deck the person picked from several', async () => {
      const other = Buffer.from(
        zipSync({ 'collection.anki2': strToU8('other') })
      );
      vi.mocked(readFile).mockResolvedValueOnce(
        Buffer.from(zipSync({ 'One.apkg': other, 'Two.apkg': deck }))
      );
      const res = makePdfRes({ owner: 42 });

      await makeController().exportPdf(
        pdfReqFor('decks.zip', { deck_entry: 'Two.apkg' }),
        res
      );

      expect(useCaseInput().equals(deck)).toBe(true);
    });
  });

  it('does not fire when the request is rejected before parsePdfOptions succeeds', async () => {
    const controller = makeController();
    const req = makeReq({ body: { backgroundColor: 'not-a-hex' } }) as Request;
    const res = makePdfRes({ owner: 42 });

    await controller.exportPdf(req, res);

    expect(trackMock).not.toHaveBeenCalledWith(
      'pdf_print_options_used',
      expect.anything()
    );
    expect(trackMock).toHaveBeenCalledWith('pdf_export_failed', {
      userId: 42,
      props: { reason: 'invalid_options', card_count_bucket: 'unknown' },
    });
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('ApkgController.exportPdf — pdf_export_failed event', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    trackMock.mockClear();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  function rejectWith(error: unknown) {
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockRejectedValue(error) };
    });
  }

  function makePdfRes(): Response {
    const res = makeRes({ owner: 42 }) as Partial<Response> & {
      setHeader?: Mock;
      send?: Mock;
    };
    res.setHeader = vi.fn();
    res.send = vi.fn();
    return res as Response;
  }

  function failedEventProps(): Record<string, unknown> | undefined {
    const call = trackMock.mock.calls.find(
      ([name]) => name === 'pdf_export_failed'
    );
    return call?.[1]?.props as Record<string, unknown> | undefined;
  }

  it.each([
    [
      'render_crashed',
      Object.assign(new PdfRenderCrashedError(), { cardCount: 2400 }),
      '1001-5000',
    ],
    [
      'render_timeout',
      Object.assign(new PdfRenderTimeoutError(), { cardCount: 300 }),
      '101-500',
    ],
    [
      'card_limit',
      // The use case module is auto-mocked, so set the field the real
      // constructor would.
      Object.assign(new CardLimitExceededError(1200), { cardCount: 1200 }),
      '1001-5000',
    ],
    ['unexpected', new Error('something unexpected'), 'unknown'],
  ])(
    'tracks reason %s with a card count bucket',
    async (reason, error, bucket) => {
      rejectWith(error);
      const controller = makeController(vi.fn().mockResolvedValue(undefined));

      await controller.exportPdf(
        makeReq({ body: {} }) as Request,
        makePdfRes()
      );

      expect(trackMock).toHaveBeenCalledWith('pdf_export_failed', {
        userId: 42,
        props: { reason, card_count_bucket: bucket },
      });
    }
  );

  it('tracks a missing upload as no_file', async () => {
    const controller = makeController();

    await controller.exportPdf(
      makeReq({ body: {}, file: undefined }) as Request,
      makePdfRes()
    );

    expect(failedEventProps()).toEqual({
      reason: 'no_file',
      card_count_bucket: 'unknown',
    });
  });

  it('records an unexpected failure in error_events and still answers 500', async () => {
    const boom = new Error('something unexpected');
    rejectWith(boom);
    const record = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(record);
    const req = makeReq({ body: {} }) as Request;
    const res = makePdfRes();

    await controller.exportPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(record).toHaveBeenCalledWith(boom, req, res);
  });

  it('does not record expected deck failures in error_events', async () => {
    rejectWith(new PdfRenderCrashedError());
    const record = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(record);

    await controller.exportPdf(makeReq({ body: {} }) as Request, makePdfRes());

    expect(record).not.toHaveBeenCalled();
  });
});

describe('ApkgController.exportCsv', () => {
  function makeCsvRes(locals: Record<string, unknown> = {}): Response {
    const res = makeRes(locals) as Partial<Response> & {
      setHeader?: Mock;
      send?: Mock;
    };
    res.setHeader = vi.fn();
    res.send = vi.fn();
    return res as Response;
  }

  let executeMock: Mock;

  beforeEach(() => {
    executeMock = vi.fn().mockResolvedValue({
      csv: Buffer.from('Model,Front,Back,Tags\r\nBasic,Q,A,\r\n'),
      deckName: 'My deck',
      noteCount: 1,
    });
    (ExportApkgToCsvUseCase as unknown as Mock).mockImplementation(function () {
      return {
        execute: executeMock,
      };
    });
  });

  it('returns 400 when no file is uploaded', async () => {
    const controller = makeController();
    const req = makeReq({ file: undefined }) as Request;
    const res = makeCsvRes();
    await controller.exportCsv(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('sends a file that is not a deck to deck making instead of refusing it', async () => {
    const controller = makeController();
    const req = makeReq({
      file: {
        ...(makeReq().file as Express.Multer.File),
        originalname: 'notes.pdf',
      },
    }) as Request;
    const res = makeCsvRes();
    await controller.exportCsv(req, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'not_a_deck' })
    );
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('answers 400 when the deck file cannot be read', async () => {
    executeMock.mockRejectedValueOnce(
      new InvalidApkgError(UNREADABLE_APKG_MESSAGE)
    );
    const controller = makeController();
    const res = makeCsvRes();

    await controller.exportCsv(makeReq() as Request, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: UNREADABLE_APKG_MESSAGE,
    });
  });

  it('sends CSV bytes with attachment headers on success', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ patreon: true });

    await controller.exportCsv(req, res);

    expect(executeMock).toHaveBeenCalledWith(expect.any(Buffer), null);
    const setHeader = (res as unknown as { setHeader: Mock }).setHeader;
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'text/csv; charset=utf-8'
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('attachment;')
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('deck.csv')
    );
    expect(setHeader).toHaveBeenCalledWith('X-Card-Count', '1');
    expect((res as unknown as { send: Mock }).send).toHaveBeenCalledWith(
      expect.any(Buffer)
    );
  });

  it('passes isPaying=false through to the use case for free users', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ patreon: false, subscriber: false });

    await controller.exportCsv(req, res);

    expect(executeMock).toHaveBeenCalledWith(expect.any(Buffer), 100);
  });

  it('returns 413 when the apkg exceeds the decompression caps', async () => {
    const { ApkgTooLargeError } = await vi.importActual<
      typeof import('../services/ApkgPreviewService/extractApkg')
    >('../services/ApkgPreviewService/extractApkg');
    executeMock.mockRejectedValueOnce(new ApkgTooLargeError());
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ patreon: true });

    await controller.exportCsv(req, res);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      message: 'This Anki package is too large to process.',
    });
  });

  it('returns 400 when the deck has no notes', async () => {
    executeMock.mockRejectedValueOnce(new CsvEmptyDeckError());
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ patreon: true });

    await controller.exportCsv(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 402 with note count when a free user exceeds the cap', async () => {
    executeMock.mockRejectedValueOnce(new CsvCardLimitExceededError(250, 100));
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes();

    await controller.exportCsv(req, res);

    expect(res.status).toHaveBeenCalledWith(402);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ note_count: 250, note_limit: 100 })
    );
  });

  // makeRes defaults locals.owner to 'user-1', so an anonymous case only exists
  // if owner is explicitly cleared. Without the override these read as
  // signed-in and quietly assert the wrong tier.
  it('caps an anonymous caller at the anonymous note limit', async () => {
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ owner: undefined });

    await controller.exportCsv(req, res);

    expect(executeMock).toHaveBeenCalledWith(expect.any(Buffer), 21);
  });

  it('tells an anonymous caller over the cap to make an account, not to pay', async () => {
    executeMock.mockRejectedValueOnce(new CsvCardLimitExceededError(340, 21));
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ owner: undefined });

    await controller.exportCsv(req, res);

    expect(res.status).toHaveBeenCalledWith(402);
    const body = (res.json as Mock).mock.calls[0][0];
    expect(body).toMatchObject({
      note_count: 340,
      note_limit: 21,
      requires_account: true,
    });
    expect(body.message).toContain('340');
    expect(body.message).not.toMatch(/upgrade/i);
  });

  it('does not tell a signed-in caller over the cap that they need an account', async () => {
    executeMock.mockRejectedValueOnce(new CsvCardLimitExceededError(250, 100));
    const controller = makeController();
    const req = makeReq() as Request;
    const res = makeCsvRes({ patreon: false, subscriber: false });

    await controller.exportCsv(req, res);

    const body = (res.json as Mock).mock.calls[0][0];
    expect(body.requires_account).toBe(false);
  });
});

describe('ApkgController.previewPdf — temp upload cleanup', () => {
  it.each([
    ['a non-.apkg upload', { originalname: 'notes.zip' }, {}],
    ['an invalid background color', {}, { backgroundColor: 'not-a-hex' }],
  ])(
    'deletes the uploaded file when rejecting %s',
    async (_label, fileOverrides, body) => {
      const fs = await import('node:fs/promises');
      const unlinkMock = fs.unlink as Mock;
      unlinkMock.mockClear();
      const controller = makeController();
      const res = makeRes() as Response;
      const req = makeReq({
        body,
        file: {
          ...(makeReq().file as Express.Multer.File),
          ...fileOverrides,
        },
      }) as Request;

      await controller.previewPdf(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(unlinkMock).toHaveBeenCalledWith('/tmp/deck.apkg');
    }
  );
});

describe('ApkgController.previewPdf', () => {
  const parsedDeck = { parsedAt: 0 };
  let parseMock: Mock;
  let previewMock: Mock;

  beforeEach(() => {
    trackMock.mockClear();
    parseMock = vi.fn().mockResolvedValue(parsedDeck);
    previewMock = vi.fn().mockResolvedValue({
      image: Buffer.from('fake-png'),
      totalCards: 42,
      previewedCards: 3,
      deckName: 'deck',
    });
    (ExportApkgToPdfUseCase as Mock).mockImplementation(function () {
      return { parseForPreview: parseMock, previewParsed: previewMock };
    });
  });

  function makePreviewRes(locals: Record<string, unknown> = {}): Response {
    const res = makeRes(locals) as Partial<Response> & { send?: Mock };
    res.send = vi.fn();
    return res as Response;
  }

  it('returns 400 when no file is uploaded', async () => {
    const controller = makeController();
    const res = makePreviewRes();

    await controller.previewPdf(
      makeReq({ body: {}, file: undefined }) as Request,
      res
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('sends a file that is not a deck to deck making instead of refusing it', async () => {
    const controller = makeController();
    const res = makePreviewRes();
    const req = makeReq({
      body: {},
      file: {
        ...(makeReq().file as Express.Multer.File),
        originalname: 'notes.pdf',
      },
    }) as Request;

    await controller.previewPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'not_a_deck' })
    );
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('returns 400 for an invalid background color before rendering', async () => {
    const controller = makeController();
    const res = makePreviewRes();
    const req = makeReq({ body: { backgroundColor: 'not-a-hex' } }) as Request;

    await controller.previewPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('returns the first page as a data URL with the card counts', async () => {
    const controller = makeController();
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(parseMock).toHaveBeenCalledWith(expect.any(Buffer));
    expect(previewMock).toHaveBeenCalledWith(parsedDeck, expect.any(Object), 3);
    expect(res.json).toHaveBeenCalledWith({
      image: `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`,
      totalCards: 42,
      previewedCards: 3,
    });
  });

  it('returns a null image and zero counts for an empty deck', async () => {
    previewMock.mockResolvedValueOnce({
      image: null,
      totalCards: 0,
      previewedCards: 0,
      deckName: 'deck',
    });
    const controller = makeController();
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(res.json).toHaveBeenCalledWith({
      image: null,
      totalCards: 0,
      previewedCards: 0,
    });
  });

  it('answers 400 with what to do for a corrupted upload', async () => {
    parseMock.mockRejectedValueOnce(
      new InvalidApkgError(
        'End of central directory record signature not found'
      )
    );
    const controller = makeController();
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: UNREADABLE_APKG_MESSAGE,
    });
  });

  it('answers 400 with the render message when the preview render fails', async () => {
    previewMock.mockRejectedValueOnce(new PdfRenderCrashedError());
    const controller = makeController();
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'This deck is too big to print in one go. Split it into smaller decks in Anki and print them one at a time.',
    });
  });

  it('records an unexpected failure and answers 500 Preview failed', async () => {
    const boom = new Error('something unexpected');
    previewMock.mockRejectedValueOnce(boom);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(record);
    const req = makeReq({ body: {} }) as Request;
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ message: 'Preview failed.' });
    expect(record).toHaveBeenCalledWith(boom, req, res);
    errorSpy.mockRestore();
  });

  it('never fires the pdf_export_failed funnel event on a preview failure', async () => {
    previewMock.mockRejectedValueOnce(new PdfRenderTimeoutError());
    const controller = makeController();
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(trackMock).not.toHaveBeenCalledWith(
      'pdf_export_failed',
      expect.anything()
    );
  });

  it('answers 503 when the render pool is already full', async () => {
    const limiter = new ConcurrencyLimiter(1);
    limiter.tryAcquire();
    const controller = makeController(undefined, limiter);
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('releases the render slot after the render settles', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const controller = makeController(undefined, limiter);

    await controller.previewPdf(
      makeReq({ body: {} }) as Request,
      makePreviewRes({ owner: 42 })
    );

    expect(limiter.inFlight).toBe(0);
  });

  it('releases the render slot even when the render throws', async () => {
    previewMock.mockRejectedValueOnce(new PdfRenderCrashedError());
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const limiter = new ConcurrencyLimiter(1);
    const controller = makeController(undefined, limiter);

    await controller.previewPdf(
      makeReq({ body: {} }) as Request,
      makePreviewRes({ owner: 42 })
    );

    expect(limiter.inFlight).toBe(0);
    errorSpy.mockRestore();
  });

  it('never acquires a render slot for a deck that fails to parse', async () => {
    parseMock.mockRejectedValueOnce(new InvalidApkgError('not a zip'));
    const limiter = new ConcurrencyLimiter(1);
    const controller = makeController(undefined, limiter);
    const res = makePreviewRes({ owner: 42 });

    await controller.previewPdf(makeReq({ body: {} }) as Request, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(limiter.inFlight).toBe(0);
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('never acquires a render slot for a request that fails validation', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const controller = makeController(undefined, limiter);

    await controller.previewPdf(
      makeReq({ body: {}, file: undefined }) as Request,
      makePreviewRes()
    );

    expect(limiter.inFlight).toBe(0);
    expect(limiter.tryAcquire()).toBe(true);
  });

  it('holds the render slot until the render settles, so a client abort cannot free it early', async () => {
    const limiter = new ConcurrencyLimiter(1);
    let resolveRender!: () => void;
    const pending = new Promise<void>((resolve) => {
      resolveRender = resolve;
    });
    previewMock.mockReturnValueOnce(
      pending.then(() => ({
        image: Buffer.from('a'),
        totalCards: 1,
        previewedCards: 1,
        deckName: 'a',
      }))
    );
    const controller = makeController(undefined, limiter);

    const inFlight = controller.previewPdf(
      makeReq({ body: {} }) as Request,
      makePreviewRes({ owner: 1 })
    );
    await vi.waitFor(() => expect(limiter.inFlight).toBe(1));

    // A second request while the first is still rendering (the client of the
    // first may have aborted — nothing released the slot) must be rejected.
    const blocked = makePreviewRes({ owner: 2 });
    await controller.previewPdf(makeReq({ body: {} }) as Request, blocked);
    expect(blocked.status).toHaveBeenCalledWith(503);

    resolveRender();
    await inFlight;
    expect(limiter.inFlight).toBe(0);

    const afterSettle = makePreviewRes({ owner: 3 });
    await controller.previewPdf(makeReq({ body: {} }) as Request, afterSettle);
    expect(afterSettle.json).toHaveBeenCalled();
  });
});
