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
  getOwner: vi.fn().mockReturnValue(null),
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
import { getOwner } from '../../../lib/User/getOwner';

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

const pickWithId = (id: string) => ({
  id,
  name: 'lecture.pdf',
  mimeType: 'application/pdf',
  iconUrl: '',
  url: '',
  sizeBytes: 1024,
  embedUrl: '',
  description: '',
  driveSuccess: true,
  isShared: false,
  lastEditedUtc: 0,
  serviceId: '',
  type: 'document',
});

async function importAs(id: string, locals: Record<string, unknown>) {
  const req = {
    body: { files: JSON.stringify([pickWithId(id)]), googleDriveAuth: 'tok' },
  } as unknown as express.Request;
  const res = {
    statusCode: 200,
    sentBody: '',
    locals,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    send(body: string) {
      res.sentBody = body;
      return res;
    },
    json() {
      return res;
    },
  };
  const handleUpload = vi.fn();
  await handleGoogleDrive(
    req,
    res as unknown as express.Response,
    handleUpload
  );
  return { res, handleUpload };
}

describe('handleGoogleDrive — the 255-character id cap for paying callers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOwner).mockReturnValue(42);
    mockedAxios.get.mockResolvedValue({
      data: Buffer.from('fake content'),
    } as never);
  });

  it.each([
    ['a subscriber or pass holder', { subscriber: true }],
    ['a lifetime patron', { patreon: true }],
  ])(
    'refuses %s a 256-character id with the no-files 400',
    async (_label, locals) => {
      const { res, handleUpload } = await importAs('a'.repeat(256), locals);

      expect(res.statusCode).toBe(400);
      expect(res.sentBody).toBe(
        'No Google Drive files selected, one is required.'
      );
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['a subscriber or pass holder', { subscriber: true }],
    ['a lifetime patron', { patreon: true }],
  ])('lets %s import a 255-character id', async (_label, locals) => {
    const { handleUpload } = await importAs('a'.repeat(255), locals);

    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(handleUpload).toHaveBeenCalledTimes(1);
  });
});
