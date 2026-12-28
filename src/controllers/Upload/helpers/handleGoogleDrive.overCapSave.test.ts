import { vi, type Mocked } from 'vitest';
import type express from 'express';

vi.mock('../../../services/observability/instrumentedAxios');

vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../data_layer/GoogleDriveRepository', () => ({
  GoogleDriveRepository: vi.fn().mockImplementation(function () {
    return {
      saveFiles: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('../../../lib/User/getOwner', () => ({
  getOwner: vi.fn().mockReturnValue(42),
}));

vi.mock('../../../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../data_layer/UsersRepository');
vi.mock('../../../services/UsersService');

import instrumentedAxios from '../../../services/observability/instrumentedAxios';
import { handleGoogleDrive } from './handleGoogleDrive';
import { FREE_USER_MAX_UPLOAD_SIZE } from '../../../lib/misc/getUploadLimits';
import { GoogleDriveRepository } from '../../../data_layer/GoogleDriveRepository';

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

describe('handleGoogleDrive — a signed-in free caller over the declared cap', () => {
  it('sends them to the limit page without saving their long-named pick', async () => {
    const pick = {
      id: 'pdf-file-id',
      name: `${'a'.repeat(296)}.pdf`,
      mimeType: 'application/pdf',
      iconUrl: '',
      url: '',
      sizeBytes: FREE_USER_MAX_UPLOAD_SIZE + 1,
      embedUrl: '',
      description: '',
      driveSuccess: true,
      isShared: false,
      lastEditedUtc: 0,
      serviceId: '',
      type: 'document',
    };
    const req = {
      body: { files: JSON.stringify([pick]), googleDriveAuth: 'valid-token' },
    } as unknown as express.Request;
    const res = {
      redirectedTo: null as string | null,
      locals: {},
      status() {
        return res;
      },
      send() {
        return res;
      },
      json() {
        return res;
      },
      redirect(url: string) {
        res.redirectedTo = url;
        return res;
      },
    };
    const handleUpload = vi.fn();

    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );

    expect(res.redirectedTo).toBe('/limit?kind=file_size');
    expect(GoogleDriveRepository).not.toHaveBeenCalled();
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
  });
});
