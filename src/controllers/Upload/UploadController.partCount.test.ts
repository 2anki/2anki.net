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
import NotionService from '../../services/NotionService';
import UploadService from '../../services/UploadService';
import JobRepository from '../../data_layer/JobRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import UploadController from './UploadController';
import { fakeUploadServiceDeps } from '../../test/fakes/uploadServiceDeps';

describe('UploadController part count error', () => {
  it('answers multer LIMIT_PART_COUNT with too_many_fields and does not convert', async () => {
    (getUploadHandler as Mock).mockImplementation(
      () =>
        (
          _req: express.Request,
          _res: express.Response,
          cb: (err?: unknown) => void
        ) => {
          cb(new multer.MulterError('LIMIT_PART_COUNT'));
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

    let capturedStatus = 0;
    const body = await new Promise<unknown>((resolve) => {
      const fakeRes = {
        locals: { patreon: false, subscriber: false },
        status: (code: number) => {
          capturedStatus = code;
          return { json: resolve };
        },
      } as unknown as express.Response;
      controller.file({} as express.Request, fakeRes);
    });

    expect(capturedStatus).toBe(400);
    expect(body).toEqual({
      code: 'too_many_fields',
      message: expect.stringContaining('200'),
    });
    expect(handleUpload).not.toHaveBeenCalled();
  });
});
