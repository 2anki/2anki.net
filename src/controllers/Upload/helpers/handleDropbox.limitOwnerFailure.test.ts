import { vi } from 'vitest';
import type express from 'express';

// The real handleDropbox calling the real handleUploadLimitError, the way it
// does in production: the promise is not awaited. Only the services behind the
// handler are stubs, so nothing leaves the machine. This covers the Dropbox
// caller only; the Google Drive, multer and UploadService callers share the
// same fire-and-forget shape but are not exercised here.
vi.mock('../../../services/observability/instrumentedAxios');
vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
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

import { handleDropbox } from './handleDropbox';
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

const overFreeCap = FREE_USER_MAX_UPLOAD_SIZE + 1;

describe('handleDropbox sending a free owner to the limit page', () => {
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

  async function pickOverCapAsFreeOwner() {
    const req = {
      body: {
        files: JSON.stringify([
          {
            bytes: overFreeCap,
            icon: '',
            id: 'id:big',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/s/big.pptx',
            linkType: 'direct',
            name: 'big.pptx',
          },
        ]),
      },
    } as unknown as express.Request;
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleDropbox(req, res, handleUpload);
    return { res, handleUpload };
  }

  it('still reaches the limit page, with nothing unhandled, when the owner lookup fails', async () => {
    setUserLookup(async () => Promise.reject(leaky('connection terminated')));

    const { res, handleUpload } = await pickOverCapAsFreeOwner();
    await vi.waitFor(() => expect(res.redirect).toHaveBeenCalledTimes(1));
    // Give an unhandled rejection the turn it needs to be reported.
    await settle();

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    expect(handleUpload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });

  it('sends an owner with an active subscription to /upload once', async () => {
    const { updateStoreSubscription, retrieveCustomer } =
      givenOneActiveSubscription();

    const { res, handleUpload } = await pickOverCapAsFreeOwner();
    await vi.waitFor(() => expect(res.redirect).toHaveBeenCalledTimes(1));
    await settle();

    expect(retrieveCustomer).toHaveBeenCalledWith('cus_1');
    expect(updateStoreSubscription).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledWith('/upload');
    expect(handleUpload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expectNothingSensitiveLogged(consoleError);
  });
});
