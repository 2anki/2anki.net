import { vi } from 'vitest';
import type express from 'express';

// The narrowest honest seam into UploadService's limit branch: the real
// handleUpload for a signed-in free owner, where reading the owner's stored
// card options throws "File too large". That lands in the outer catch of
// convertUpload, which calls the real handleUploadLimitError without awaiting
// it. NOT covered: a limit error raised from deeper in the conversion
// (handleSyncUpload, the worker, Claude), which reaches the same catch branch
// but needs the heavy fixtures other UploadService tests build.
vi.mock('../data_layer', async (importActual) => ({
  ...(await importActual<typeof import('../data_layer')>()),
  getDatabase: vi.fn().mockReturnValue({}),
}));
vi.mock('../services/EmailService/EmailService', async (importActual) => ({
  ...(await importActual<
    typeof import('../services/EmailService/EmailService')
  >()),
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));
vi.mock('../data_layer/UsersRepository');
vi.mock('../services/UsersService');
vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
  updateStoreSubscription: vi.fn(),
}));
vi.mock('../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

import { getDatabase } from '../data_layer';
import SubscriptionService from './SubscriptionService';
import UploadService from './UploadService';
import { IUploadRepository } from '../data_layer/UploadRespository';
import JobRepository from '../data_layer/JobRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { fakeUploadServiceDeps } from '../test/fakes/uploadServiceDeps';
import {
  collectUnhandled,
  expectNothingSensitiveLogged,
  givenOneActiveSubscription,
  leaky,
  makeRes,
  resetLimitOwnerMocks,
  setUserLookup,
  settle,
} from '../test/uploadLimitOwnerFailure';

describe('UploadService.handleUpload sending a free owner over the limit to the limit page', () => {
  const collector = collectUnhandled();
  const unhandled = collector.unhandled;
  let consoleError: ReturnType<typeof vi.spyOn>;
  let consoleInfo: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    unhandled.length = 0;
    collector.start();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {});
    resetLimitOwnerMocks();
  });

  afterEach(() => {
    collector.stop();
    consoleError.mockRestore();
    consoleInfo.mockRestore();
  });

  async function uploadAsFreeOwner(res: ReturnType<typeof makeRes>) {
    const service = new UploadService(
      {} as IUploadRepository,
      {} as JobRepository,
      {
        // The step that throws: the owner's stored card options.
        getCardOptions: vi.fn().mockRejectedValue(new Error('File too large')),
      } as unknown as UsersRepository,
      ...fakeUploadServiceDeps()
    );
    const req = {
      headers: {},
      body: {},
      cookies: {},
      files: [
        {
          originalname: 'notes.md',
          size: 5,
          buffer: Buffer.from('# hi\n'),
          path: '/nonexistent/notes.md',
        },
      ],
    } as unknown as express.Request;
    await service.handleUpload(req, res);
    // The handler is not awaited by the catch; give it, and any unhandled
    // rejection, the turns they need.
    await settle();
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
      await uploadAsFreeOwner(res);

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(res.send).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
      expectNothingSensitiveLogged(consoleError, consoleInfo);
    }
  );

  it('writes nothing more when the headers are already sent', async () => {
    setUserLookup(async () => Promise.reject(leaky('lookup')));
    const res = makeRes({ headersSent: true });
    await uploadAsFreeOwner(res);

    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError, consoleInfo);
  });

  it('answers once with a plain 500 when the redirect throws', async () => {
    const res = makeRes({
      redirect: vi.fn(() => {
        throw leaky('redirect broke');
      }),
    });
    await uploadAsFreeOwner(res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError, consoleInfo);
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
    await uploadAsFreeOwner(res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.send).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError, consoleInfo);
  });

  it('sends an owner with an active subscription to /upload once', async () => {
    const { updateStoreSubscription, retrieveCustomer } =
      givenOneActiveSubscription();
    const res = makeRes();
    await uploadAsFreeOwner(res);

    expect(retrieveCustomer).toHaveBeenCalledWith('cus_1');
    expect(updateStoreSubscription).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledWith('/upload');
    expect(res.send).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError, consoleInfo);
  });
});
