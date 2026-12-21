import { vi } from 'vitest';
import type express from 'express';

// The real handleGoogleDrive calling the real handleUploadLimitError, the way
// production does: the promise is not awaited, so a rejection from it would be
// unhandled and exit the process. Only the services behind the handler are
// stubs, and failures are injected there. Covers the Google Drive caller (the
// declared total over the free limit); the Dropbox, multer and UploadService
// callers have their own files.
vi.mock('../../../services/observability/instrumentedAxios');
vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));
vi.mock('../../../data_layer/GoogleDriveRepository', () => ({
  GoogleDriveRepository: vi.fn().mockImplementation(function () {
    return { saveFiles: vi.fn().mockResolvedValue(undefined) };
  }),
}));
vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));
vi.mock('../../../data_layer/UsersRepository');
vi.mock('../../../services/UsersService');
vi.mock('../../../lib/integrations/stripe', () => ({
  getStripe: vi.fn(),
  updateStoreSubscription: vi.fn(),
}));
vi.mock('../../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

import { handleGoogleDrive } from './handleGoogleDrive';
import { getDatabase } from '../../../data_layer';
import SubscriptionService from '../../../services/SubscriptionService';
import { FREE_USER_MAX_UPLOAD_SIZE } from '../../../lib/misc/getUploadLimits';
import {
  collectUnhandled,
  expectNothingSensitiveLogged,
  givenOneActiveSubscription,
  leaky,
  makeRes,
  resetLimitOwnerMocks,
  setUserLookup,
  settle,
} from '../../../test/uploadLimitOwnerFailure';

describe('handleGoogleDrive sending a free owner over the limit to the limit page', () => {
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

  async function pickOverCap(res: ReturnType<typeof makeRes>) {
    const req = {
      body: {
        files: JSON.stringify([
          {
            id: 'drive-1',
            name: 'big.pdf',
            mimeType: 'application/pdf',
            sizeBytes: FREE_USER_MAX_UPLOAD_SIZE + 1,
          },
        ]),
        googleDriveAuth: 'valid-token',
      },
    } as unknown as express.Request;
    const handleUpload = vi.fn();
    await handleGoogleDrive(req, res, handleUpload);
    // The handler is not awaited by the caller; give it, and any unhandled
    // rejection, the turns they need.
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
      const handleUpload = await pickOverCap(res);

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(res.send).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
      expectNothingSensitiveLogged(consoleError);
    }
  );

  it('writes nothing more when the headers are already sent', async () => {
    setUserLookup(async () => Promise.reject(leaky('lookup')));
    const res = makeRes({ headersSent: true });
    const handleUpload = await pickOverCap(res);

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
    const handleUpload = await pickOverCap(res);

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
    await pickOverCap(res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.send).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('sends an owner with an active subscription to /upload once', async () => {
    const { updateStoreSubscription, retrieveCustomer } =
      givenOneActiveSubscription();
    const res = makeRes();
    const handleUpload = await pickOverCap(res);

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
