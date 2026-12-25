import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { vi, type Mock } from 'vitest';
import express from 'express';
import multer from 'multer';

vi.mock('../../lib/misc/GetUploadHandler', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/misc/GetUploadHandler')>()),
  getUploadHandler: vi.fn(),
}));

vi.mock('../../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn().mockResolvedValue([]) },
}));

import { getUploadHandler } from '../../lib/misc/GetUploadHandler';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { IUploadRepository } from '../../data_layer/UploadRespository';
import NotionTokens from '../../data_layer/public/NotionTokens';
import Uploads from '../../data_layer/public/Uploads';
import NotionService from '../../services/NotionService';
import UploadService from '../../services/UploadService';
import JobRepository from '../../data_layer/JobRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import UploadController from './UploadController';
import ErrorHandler from '../../routes/middleware/ErrorHandler';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';

function buildUsersRepo(): UsersRepository {
  return {
    getCardUsage: vi
      .fn()
      .mockResolvedValue({ cards_used: 0, month_started_at: new Date() }),
    incrementCardUsage: vi.fn().mockResolvedValue(1),
  } as unknown as UsersRepository;
}

describe('Upload file', () => {
  test('upload failed is caught', async () => {
    // Arrange
    const repository: IUploadRepository = {
      deleteUpload: function (owner: number, _key: string): Promise<number> {
        return Promise.resolve(1);
      },
      getUploadsByOwner: function (owner: number): Promise<Uploads[]> {
        return Promise.resolve([]);
      },
      findByIdAndOwner: function (
        _id: number,
        _owner: number
      ): Promise<Uploads | null> {
        return Promise.resolve(null);
      },
      findConnectorDeckByObjectId: function (
        _objectId: string
      ): Promise<Uploads | null> {
        return Promise.resolve(null);
      },
      findByKey: function (
        _owner: number,
        _key: string
      ): Promise<Uploads | null> {
        return Promise.resolve(null);
      },
      findAllByObjectIdAndOwner: function (
        _objectId: string,
        _owner: number
      ): Promise<Uploads[]> {
        return Promise.resolve([]);
      },
      update: function (
        owner: number,
        filename: string,
        key: string,
        size_mb: number
      ): Promise<Uploads[]> {
        return Promise.resolve([]);
      },
      getLastUploadForUser: function (_userId: number) {
        return Promise.resolve(null);
      },
      getLastReconvertibleUpload: function (_userId: number) {
        return Promise.resolve(null);
      },
      findByOwnerAndDedupeKey: function (
        _owner: number,
        _dedupeKey: string
      ): Promise<Uploads | null> {
        return Promise.resolve(null);
      },
      insertNativeDeck: function (): Promise<Uploads> {
        return Promise.reject(new Error('not implemented'));
      },
      insertNotionDeck: vi.fn(),
      insertConvertedDeck: function (): Promise<Uploads> {
        return Promise.reject(new Error('not implemented'));
      },
    };
    const notionRepository: INotionRepository = {
      getNotionData: function (owner: string | number): Promise<NotionTokens> {
        return Promise.resolve({ owner: 1, token: '...' } as NotionTokens);
      },
      saveNotionToken: function (
        user: number,
        data: { [key: string]: string },
        hash: (token: string) => string
      ): Promise<boolean> {
        return Promise.resolve(true);
      },
      getNotionToken: function (owner: string): Promise<string> {
        return Promise.resolve('...');
      },
      deleteBlocksByOwner: function (owner: number): Promise<number> {
        return Promise.resolve(owner);
      },
      deleteNotionData(owner: number): Promise<boolean> {
        return Promise.resolve(true);
      },
      markTokenInvalid: vi.fn().mockResolvedValue(undefined),
      clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
      setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    };
    const uploadService = new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const notionService = new NotionService(notionRepository);
    const uploadController = new UploadController(uploadService, notionService);

    // Act
    const jsonSpy = vi.fn();
    let capturedStatus = 0;

    // Assert
    await uploadController.file(
      {} as express.Request,
      {
        status: (code: number) => {
          capturedStatus = code;
          return { json: jsonSpy } as unknown as express.Response;
        },
      } as unknown as express.Response
    );

    expect(capturedStatus).toBe(400);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });
});

describe('Upload file — multer error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test.each([
    // `.array('pakker', 21)` reports the 22nd file this way (multer index.js).
    new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'pakker'),
    // `limits.files`, if it were ever set, reports it this way.
    new multer.MulterError('LIMIT_FILE_COUNT'),
  ])(
    'returns 400 with code=too_many_files on the multer count error %s, without converting',
    async (multerError) => {
      // multer has already deleted every temp file by the time it reports the
      // count limit; running the conversion on the dead placeholders used to
      // answer "your upload didn't finish" instead of naming the cap.
      (getUploadHandler as Mock).mockImplementation(
        () =>
          (
            req: express.Request,
            _res: express.Response,
            cb: (err?: unknown) => void
          ) => {
            req.files = [{ path: '/gone/1' }, { path: '/gone/2' }] as never;
            cb(multerError);
          }
      );

      const uploadService = new UploadService(
        {} as IUploadRepository,
        {} as JobRepository,
        buildUsersRepo(),
        ...fakeUploadServiceDeps()
      );
      const handleUpload = vi
        .spyOn(uploadService, 'handleUpload')
        .mockResolvedValue(undefined);
      const notionService = new NotionService({} as INotionRepository);
      const controller = new UploadController(uploadService, notionService);

      const jsonSpy = vi.fn();
      let capturedStatus = 0;
      await new Promise<void>((resolve) => {
        const fakeRes = {
          locals: { patreon: false, subscriber: false },
          status: (code: number) => {
            capturedStatus = code;
            return {
              json: (body: unknown) => {
                jsonSpy(body);
                resolve();
              },
            };
          },
        } as unknown as express.Response;
        controller.file({} as express.Request, fakeRes);
      });

      expect(capturedStatus).toBe(400);
      expect(jsonSpy).toHaveBeenCalledWith({
        code: 'too_many_files',
        message: expect.stringContaining('21'),
      });
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  function brokenUploadController(
    error: Error,
    files: { path: string }[] = [{ path: '/gone/1' }]
  ) {
    (getUploadHandler as Mock).mockImplementation(
      () =>
        (
          req: express.Request,
          _res: express.Response,
          cb: (err?: unknown) => void
        ) => {
          req.files = files as never;
          cb(error);
        }
    );
    const uploadService = new UploadService(
      {} as IUploadRepository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const handleUpload = vi
      .spyOn(uploadService, 'handleUpload')
      .mockResolvedValue(undefined);
    const controller = new UploadController(
      uploadService,
      new NotionService({} as INotionRepository)
    );
    return { controller, handleUpload };
  }

  test.each([
    ['a client that closed the connection', new Error('Request closed')],
    ['a truncated multipart body', new Error('Unexpected end of form')],
  ])(
    'answers upload_incomplete for %s without converting the deleted temp files',
    async (_label, error) => {
      const { controller, handleUpload } = brokenUploadController(error);
      const jsonSpy = vi.fn();
      let capturedStatus = 0;
      const fakeRes = {
        locals: {},
        status: (code: number) => {
          capturedStatus = code;
          return { json: jsonSpy };
        },
      } as unknown as express.Response;

      controller.file({ cookies: {} } as express.Request, fakeRes);
      await new Promise((r) => setImmediate(r));

      expect(handleUpload).not.toHaveBeenCalled();
      expect(capturedStatus).toBe(400);
      expect(jsonSpy).toHaveBeenCalledWith({
        code: 'upload_incomplete',
        message:
          'Your upload didn’t finish, so there was nothing to convert. Upload the file again.',
      });
    }
  );

  test.each([
    [
      'user-instructions',
      'Your user instructions for PDF conversion are too long. Shorten them under PDF & AI in Settings, then upload again.',
      { setting: 'user_instructions' },
    ],
    [
      'deckName',
      'Your saved deck name is too long. Shorten it under Deck name in Settings, then upload again.',
      { setting: 'deck_name' },
    ],
    [
      'template',
      'A setting saved in this browser is too long to send with your upload. Open Settings, choose Reset to defaults, and upload again.',
      {},
    ],
  ])(
    'answers an over-long %s field with 413 and copy about that setting',
    async (field, message, setting) => {
      const { controller, handleUpload } = brokenUploadController(
        new multer.MulterError('LIMIT_FIELD_VALUE', field)
      );
      let status = 0;
      const jsonSpy = vi.fn();
      const fakeRes = {
        locals: {},
        status: (code: number) => {
          status = code;
          return { json: jsonSpy };
        },
      } as unknown as express.Response;

      controller.file({ cookies: {} } as express.Request, fakeRes);
      await new Promise((r) => setImmediate(r));

      expect(handleUpload).not.toHaveBeenCalled();
      expect(status).toBe(413);
      expect(jsonSpy).toHaveBeenCalledWith({
        code: 'setting_too_long',
        message,
        ...setting,
      });
    }
  );

  test('asks for a few files at a time when a batch broke off', async () => {
    const { controller } = brokenUploadController(new Error('Request closed'), [
      { path: '/gone/1' },
      { path: '/gone/2' },
      { path: '/gone/3' },
    ]);
    const jsonSpy = vi.fn();
    const fakeRes = {
      locals: {},
      status: () => ({ json: jsonSpy }),
    } as unknown as express.Response;

    controller.file({ cookies: {} } as express.Request, fakeRes);
    await new Promise((r) => setImmediate(r));

    expect(jsonSpy).toHaveBeenCalledWith({
      code: 'upload_incomplete',
      message:
        'Your upload didn’t finish, so there was nothing to convert. Upload the files again, a few at a time.',
    });
  });

  test('sends nothing when the visitor has already left', async () => {
    const { controller, handleUpload } = brokenUploadController(
      new Error('Request aborted')
    );
    const status = vi.fn();
    const fakeRes = {
      locals: {},
      destroyed: true,
      status,
    } as unknown as express.Response;

    controller.file({ cookies: {} } as express.Request, fakeRes);
    await new Promise((r) => setImmediate(r));

    expect(handleUpload).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  test('returns 413 with code=too_large when multer LIMIT_FILE_SIZE fires', async () => {
    const multerError = new multer.MulterError('LIMIT_FILE_SIZE');
    (getUploadHandler as Mock).mockImplementation(
      () =>
        (
          _req: express.Request,
          _res: express.Response,
          cb: (err?: unknown) => void
        ) => {
          cb(multerError);
        }
    );

    const jsonSpy = vi.fn();
    let capturedStatus = 0;

    const repository = {
      deleteUpload: vi.fn(),
      getUploadsByOwner: vi.fn().mockResolvedValue([]),
      findByIdAndOwner: vi.fn().mockResolvedValue(null),
      findConnectorDeckByObjectId: vi.fn().mockResolvedValue(null),
      findByKey: vi.fn().mockResolvedValue(null),
      findAllByObjectIdAndOwner: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue([]),
      getLastUploadForUser: vi.fn().mockResolvedValue(null),
      getLastReconvertibleUpload: vi.fn().mockResolvedValue(null),
      findByOwnerAndDedupeKey: vi.fn().mockResolvedValue(null),
      insertNativeDeck: vi.fn(),
      insertNotionDeck: vi.fn(),
      insertConvertedDeck: vi.fn(),
    };
    const notionRepository: INotionRepository = {
      getNotionData: vi.fn() as INotionRepository['getNotionData'],
      saveNotionToken: vi.fn() as INotionRepository['saveNotionToken'],
      getNotionToken: vi.fn() as INotionRepository['getNotionToken'],
      deleteBlocksByOwner: vi.fn() as INotionRepository['deleteBlocksByOwner'],
      deleteNotionData: vi.fn() as INotionRepository['deleteNotionData'],
      markTokenInvalid: vi.fn().mockResolvedValue(undefined),
      clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
      setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    };
    const uploadService = new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const notionService = new NotionService(notionRepository);
    const controller = new UploadController(uploadService, notionService);

    await new Promise<void>((resolve) => {
      const fakeRes = {
        locals: {},
        status: (code: number) => {
          capturedStatus = code;
          return {
            json: (body: unknown) => {
              jsonSpy(body);
              resolve();
            },
          };
        },
      } as unknown as express.Response;
      controller.file({} as express.Request, fakeRes);
    });

    expect(capturedStatus).toBe(413);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'too_large',
        // Plan-neutral copy: the cap differs per tier (100MB free, larger for
        // paying), so the message must not hardcode a number.
        message: expect.stringContaining('size limit'),
      })
    );
  });
});

describe('UploadController.retryPdfWithCredential rate limit', () => {
  test('returns 429 when the limiter rejects the IP', async () => {
    const repository = {
      deleteUpload: vi.fn(),
      getUploadsByOwner: vi.fn().mockResolvedValue([]),
      findByIdAndOwner: vi.fn().mockResolvedValue(null),
      findConnectorDeckByObjectId: vi.fn().mockResolvedValue(null),
      findByKey: vi.fn().mockResolvedValue(null),
      findAllByObjectIdAndOwner: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue([]),
      getLastUploadForUser: vi.fn().mockResolvedValue(null),
      getLastReconvertibleUpload: vi.fn().mockResolvedValue(null),
      findByOwnerAndDedupeKey: vi.fn().mockResolvedValue(null),
      insertNativeDeck: vi.fn(),
      insertNotionDeck: vi.fn(),
      insertConvertedDeck: vi.fn(),
    };
    const notionRepository: INotionRepository = {
      getNotionData: vi.fn() as INotionRepository['getNotionData'],
      saveNotionToken: vi.fn() as INotionRepository['saveNotionToken'],
      getNotionToken: vi.fn() as INotionRepository['getNotionToken'],
      deleteBlocksByOwner: vi.fn() as INotionRepository['deleteBlocksByOwner'],
      deleteNotionData: vi.fn() as INotionRepository['deleteNotionData'],
      markTokenInvalid: vi.fn().mockResolvedValue(undefined),
      clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
      setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    };
    const uploadService = new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const notionService = new NotionService(notionRepository);

    const blockingLimiter = { check: vi.fn().mockReturnValue(false) };
    const controller = new UploadController(
      uploadService,
      notionService,
      undefined,
      undefined,
      undefined,
      undefined,
      blockingLimiter
    );

    const jsonSpy = vi.fn();
    let capturedStatus = 0;
    const capturedHeaders: Record<string, string> = {};

    const req = {
      file: {
        path: '/tmp/does-not-need-to-exist.pdf',
        originalname: 'foo.pdf',
      },
      body: {},
      headers: { 'x-forwarded-for': '10.0.0.1' },
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as express.Request;

    const res = {
      locals: {},
      set: (name: string, value: string) => {
        capturedHeaders[name] = value;
        return res;
      },
      status: (code: number) => {
        capturedStatus = code;
        return { json: jsonSpy } as unknown as express.Response;
      },
    } as unknown as express.Response;

    await controller.retryPdfWithCredential(req, res);

    expect(blockingLimiter.check).toHaveBeenCalledTimes(1);
    expect(capturedStatus).toBe(429);
    expect(capturedHeaders['Retry-After']).toBe('60');
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Too many password attempts'),
      })
    );
  });

  test('keeps a refused password at the prompt with needs_password', async () => {
    const repository = {
      deleteUpload: vi.fn(),
      getUploadsByOwner: vi.fn().mockResolvedValue([]),
      findByIdAndOwner: vi.fn().mockResolvedValue(null),
      findConnectorDeckByObjectId: vi.fn().mockResolvedValue(null),
      findByKey: vi.fn().mockResolvedValue(null),
      findAllByObjectIdAndOwner: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue([]),
      getLastUploadForUser: vi.fn().mockResolvedValue(null),
      getLastReconvertibleUpload: vi.fn().mockResolvedValue(null),
      findByOwnerAndDedupeKey: vi.fn().mockResolvedValue(null),
      insertNativeDeck: vi.fn(),
      insertNotionDeck: vi.fn(),
      insertConvertedDeck: vi.fn(),
    };
    const notionRepository: INotionRepository = {
      getNotionData: vi.fn() as INotionRepository['getNotionData'],
      saveNotionToken: vi.fn() as INotionRepository['saveNotionToken'],
      getNotionToken: vi.fn() as INotionRepository['getNotionToken'],
      deleteBlocksByOwner: vi.fn() as INotionRepository['deleteBlocksByOwner'],
      deleteNotionData: vi.fn() as INotionRepository['deleteNotionData'],
      markTokenInvalid: vi.fn().mockResolvedValue(undefined),
      clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
      setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    };
    const uploadService = new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const notionService = new NotionService(notionRepository);

    const allowingLimiter = { check: vi.fn().mockReturnValue(true) };
    const controller = new UploadController(
      uploadService,
      notionService,
      undefined,
      undefined,
      undefined,
      undefined,
      allowingLimiter
    );

    const tempPdf = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'retry-credential-')),
      'upload.pdf'
    );
    fs.writeFileSync(tempPdf, '%PDF-1.4');
    const jsonSpy = vi.fn();
    let capturedStatus = 0;

    const req = {
      file: {
        path: tempPdf,
        originalname: 'foo.pdf',
      },
      body: {},
      headers: { 'x-forwarded-for': '10.0.0.1' },
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as express.Request;

    const res = {
      locals: {},
      status: (code: number) => {
        capturedStatus = code;
        return { json: jsonSpy } as unknown as express.Response;
      },
    } as unknown as express.Response;

    await controller.retryPdfWithCredential(req, res);

    expect(capturedStatus).toBe(400);
    expect(jsonSpy).toHaveBeenCalledWith({
      error: 'needs_password',
      message: 'Invalid credential.',
    });
    await vi.waitFor(() => expect(fs.existsSync(tempPdf)).toBe(false));
  });

  test('returns 400 when no file is provided (before rate limit check)', async () => {
    const repository = {
      deleteUpload: vi.fn(),
      getUploadsByOwner: vi.fn().mockResolvedValue([]),
      findByIdAndOwner: vi.fn().mockResolvedValue(null),
      findConnectorDeckByObjectId: vi.fn().mockResolvedValue(null),
      findByKey: vi.fn().mockResolvedValue(null),
      findAllByObjectIdAndOwner: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue([]),
      getLastUploadForUser: vi.fn().mockResolvedValue(null),
      getLastReconvertibleUpload: vi.fn().mockResolvedValue(null),
      findByOwnerAndDedupeKey: vi.fn().mockResolvedValue(null),
      insertNativeDeck: vi.fn(),
      insertNotionDeck: vi.fn(),
      insertConvertedDeck: vi.fn(),
    };
    const notionRepository: INotionRepository = {
      getNotionData: vi.fn() as INotionRepository['getNotionData'],
      saveNotionToken: vi.fn() as INotionRepository['saveNotionToken'],
      getNotionToken: vi.fn() as INotionRepository['getNotionToken'],
      deleteBlocksByOwner: vi.fn() as INotionRepository['deleteBlocksByOwner'],
      deleteNotionData: vi.fn() as INotionRepository['deleteNotionData'],
      markTokenInvalid: vi.fn().mockResolvedValue(undefined),
      clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
      setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    };
    const uploadService = new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    const notionService = new NotionService(notionRepository);

    const blockingLimiter = { check: vi.fn().mockReturnValue(false) };
    const controller = new UploadController(
      uploadService,
      notionService,
      undefined,
      undefined,
      undefined,
      undefined,
      blockingLimiter
    );

    const jsonSpy = vi.fn();
    let capturedStatus = 0;

    const req = {
      file: undefined,
      body: {},
      headers: {},
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as express.Request;

    const res = {
      locals: {},
      status: (code: number) => {
        capturedStatus = code;
        return { json: jsonSpy } as unknown as express.Response;
      },
    } as unknown as express.Response;

    await controller.retryPdfWithCredential(req, res);

    expect(blockingLimiter.check).not.toHaveBeenCalled();
    expect(capturedStatus).toBe(400);
  });
});

describe('UploadController.getUploads', () => {
  function buildService(rows: Uploads[]): UploadService {
    const repository = {
      getUploadsByOwner: vi.fn().mockResolvedValue(rows),
    } as unknown as IUploadRepository;
    return new UploadService(
      repository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
  }

  it('maps rows to a typed response carrying the image-drop metadata', async () => {
    const row = {
      id: 7,
      owner: 42,
      key: 'owner-42-deck.apkg',
      filename: 'notes.apkg',
      object_id: null,
      size_mb: 1,
      created_at: new Date('2026-10-06T00:00:00Z'),
      source: null,
      dedupe_key: 'secret-hash',
      dropped_image_count: 3,
      image_drop_reason: 'notion_html_no_folder',
    } as unknown as Uploads;
    const controller = new UploadController(
      buildService([row]),
      {} as unknown as NotionService
    );
    const jsonSpy = vi.fn();
    const res = {
      locals: { owner: 42 },
      json: jsonSpy,
      status: vi.fn(),
    } as unknown as express.Response;

    await controller.getUploads({} as express.Request, res);

    expect(jsonSpy).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 7,
        dropped_image_count: 3,
        image_drop_reason: 'notion_html_no_folder',
        created_at: '2026-10-06T00:00:00.000Z',
      }),
    ]);
    const [payload] = jsonSpy.mock.calls[0] as [Record<string, unknown>[]];
    expect(payload[0]).not.toHaveProperty('dedupe_key');
  });

  it('carries the count of cards skipped for having no answer', async () => {
    const row = {
      id: 8,
      owner: 42,
      key: 'owner-42-blank.apkg',
      filename: 'blank.apkg',
      object_id: null,
      size_mb: 1,
      created_at: new Date('2026-10-30T00:00:00Z'),
      source: 'web',
      dropped_image_count: null,
      image_drop_reason: null,
      empty_back_count: 5,
    } as unknown as Uploads;
    const controller = new UploadController(
      buildService([row]),
      {} as unknown as NotionService
    );
    const jsonSpy = vi.fn();
    const res = {
      locals: { owner: 42 },
      json: jsonSpy,
      status: vi.fn(),
    } as unknown as express.Response;

    await controller.getUploads({} as express.Request, res);

    expect(jsonSpy).toHaveBeenCalledWith([
      expect.objectContaining({ id: 8, empty_back_count: 5 }),
    ]);
  });

  it('carries the files Claude made no cards from, and none for an older row', async () => {
    const base = {
      owner: 42,
      object_id: null,
      size_mb: 1,
      created_at: new Date('2026-11-09T00:00:00Z'),
      source: null,
      dropped_image_count: null,
      image_drop_reason: null,
      empty_back_count: null,
    };
    const rows = [
      {
        ...base,
        id: 9,
        key: 'owner-42-zip.apkg',
        filename: 'zip.apkg',
        skipped_ai_files: [{ name: 'week 3.pdf', reason: 'declined' }],
      },
      {
        ...base,
        id: 10,
        key: 'owner-42-old.apkg',
        filename: 'old.apkg',
        skipped_ai_files: null,
      },
    ] as unknown as Uploads[];
    const controller = new UploadController(
      buildService(rows),
      {} as unknown as NotionService
    );
    const jsonSpy = vi.fn();
    const res = {
      locals: { owner: 42 },
      json: jsonSpy,
      status: vi.fn(),
    } as unknown as express.Response;

    await controller.getUploads({} as express.Request, res);

    expect(jsonSpy).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 9,
        skipped_ai_files: [{ name: 'week 3.pdf', reason: 'declined' }],
      }),
      expect.objectContaining({ id: 10, skipped_ai_files: [] }),
    ]);
  });
});

describe('Upload file — a rejection after multer finishes', () => {
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', recordUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', recordUnhandled);
  });

  test('answers through ErrorHandler instead of leaving the request open', async () => {
    (getUploadHandler as Mock).mockImplementation(
      () =>
        (
          req: express.Request,
          _res: express.Response,
          cb: (err?: unknown) => void
        ) => {
          req.files = [];
          cb();
        }
    );
    const uploadService = new UploadService(
      {} as IUploadRepository,
      {} as JobRepository,
      buildUsersRepo(),
      ...fakeUploadServiceDeps()
    );
    vi.spyOn(uploadService, 'handleUpload').mockRejectedValue(
      new Error('the conversion store went away')
    );
    const controller = new UploadController(
      uploadService,
      new NotionService({} as INotionRepository)
    );
    const app = express();
    app.post('/api/upload/file', (req, res) => controller.file(req, res));
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        void ErrorHandler(res, req, err);
      }
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/upload/file`, {
        method: 'POST',
        signal: AbortSignal.timeout(2000),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        code: 'unknown',
        message: 'the conversion store went away',
      });
      expect(unhandled).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
