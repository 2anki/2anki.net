import { vi, type Mock } from 'vitest';
import type express from 'express';

// The real UploadController.file calling the real handleUploadLimitError from
// the multer error callback. Multer ignores the promise the callback returns,
// so a rejection from the handler would be unhandled and exit the process; the
// stub handler here ignores it the same way. Only the services behind the
// handler are stubs, and failures are injected there. Covers the multer-error
// caller only; the Google Drive, Dropbox and UploadService callers have their
// own files.
vi.mock('../../lib/misc/GetUploadHandler', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/misc/GetUploadHandler')>()),
  getUploadHandler: vi.fn(),
}));
vi.mock('../../data_layer', async (importActual) => ({
  ...(await importActual<typeof import('../../data_layer')>()),
  getDatabase: vi.fn().mockReturnValue({}),
}));
vi.mock('../../services/EmailService/EmailService', async (importActual) => ({
  ...(await importActual<
    typeof import('../../services/EmailService/EmailService')
  >()),
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));
vi.mock('../../data_layer/UsersRepository');
vi.mock('../../services/UsersService');
vi.mock('../../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
  updateStoreSubscription: vi.fn(),
}));
vi.mock('../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

import { getUploadHandler } from '../../lib/misc/GetUploadHandler';
import { getDatabase } from '../../data_layer';
import SubscriptionService from '../../services/SubscriptionService';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { IUploadRepository } from '../../data_layer/UploadRespository';
import NotionService from '../../services/NotionService';
import UploadService from '../../services/UploadService';
import JobRepository from '../../data_layer/JobRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import UploadController from './UploadController';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';
import {
  collectUnhandled,
  expectNothingSensitiveLogged,
  givenOneActiveSubscription,
  leaky,
  makeRes,
  resetLimitOwnerMocks,
  setUserLookup,
  settle,
} from '../../test/uploadLimitOwnerFailure';

describe('UploadController.file sending a free owner over the limit to the limit page', () => {
  const collector = collectUnhandled();
  const unhandled = collector.unhandled;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    unhandled.length = 0;
    collector.start();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    resetLimitOwnerMocks();
  });

  afterEach(() => {
    collector.stop();
    consoleError.mockRestore();
  });

  async function multerReports(error: Error, res: ReturnType<typeof makeRes>) {
    (getUploadHandler as Mock).mockImplementation(
      () =>
        (
          _req: express.Request,
          _res: express.Response,
          cb: (err?: unknown) => void
        ) => {
          // Like multer: the callback's promise is dropped.
          void cb(error);
        }
    );
    const uploadService = new UploadService(
      {} as IUploadRepository,
      {} as JobRepository,
      {} as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const handleUpload = vi
      .spyOn(uploadService, 'handleUpload')
      .mockResolvedValue(undefined);
    const controller = new UploadController(
      uploadService,
      new NotionService({} as INotionRepository)
    );
    controller.file({ cookies: {}, body: {} } as express.Request, res);
    await settle();
    return handleUpload;
  }

  it.each([
    [
      'the owner lookup rejects',
      () => setUserLookup(async () => Promise.reject(leaky('lookup'))),
    ],
    [
      'getDatabase throws',
      () =>
        vi.mocked(getDatabase).mockImplementation(() => {
          throw leaky('no database');
        }),
    ],
    [
      'the subscription lookup rejects',
      () =>
        vi
          .mocked(SubscriptionService.findActiveStripeSubscriptions)
          .mockRejectedValue(leaky('stripe down')),
    ],
  ])(
    'redirects once to the file_size limit page when %s',
    async (_label, inject) => {
      inject();
      const res = makeRes();
      const handleUpload = await multerReports(
        new Error('File too large'),
        res
      );

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(res.send).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
      expectNothingSensitiveLogged(consoleError);
    }
  );

  it('keeps the card_count kind when the lookup fails', async () => {
    setUserLookup(async () => Promise.reject(leaky('lookup')));
    const res = makeRes();
    await multerReports(new Error('You can only add 100 cards at a time'), res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=card_count');
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('writes nothing more when the headers are already sent', async () => {
    setUserLookup(async () => Promise.reject(leaky('lookup')));
    const res = makeRes({ headersSent: true });
    const handleUpload = await multerReports(new Error('File too large'), res);

    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('answers once with a plain 500 when the redirect throws', async () => {
    const res = makeRes({
      redirect: vi.fn(() => {
        throw leaky('redirect broke');
      }),
    });
    const handleUpload = await multerReports(new Error('File too large'), res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledTimes(1);
    expect(handleUpload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('does not reject when the redirect and the fallback response both throw', async () => {
    const res = makeRes({
      redirect: vi.fn(() => {
        throw leaky('redirect broke');
      }),
      status: vi.fn(() => {
        throw leaky('socket gone');
      }),
    });
    await multerReports(new Error('File too large'), res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.send).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('sends an owner with an active subscription to /upload once', async () => {
    const { updateStoreSubscription, retrieveCustomer } =
      givenOneActiveSubscription();
    const res = makeRes();
    const handleUpload = await multerReports(new Error('File too large'), res);

    expect(retrieveCustomer).toHaveBeenCalledWith('cus_1');
    expect(updateStoreSubscription).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledWith('/upload');
    expect(res.send).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });
});
