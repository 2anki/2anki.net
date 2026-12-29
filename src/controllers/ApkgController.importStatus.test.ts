import { vi } from 'vitest';
import { Request, Response } from 'express';
import ApkgController from './ApkgController';
import DownloadService from '../services/DownloadService';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import PdfRenderService from '../services/PdfRenderService';
import { NotionService } from '../services/NotionService/NotionService';
import JobRepository from '../data_layer/JobRepository';

function buildController(job: Record<string, unknown>) {
  const jobRepository = {
    findJobById: vi.fn().mockResolvedValue(job),
  } as unknown as JobRepository;
  return new ApkgController(
    {} as DownloadService,
    {} as ApkgPreviewService,
    {} as PdfRenderService,
    {} as NotionService,
    jobRepository
  );
}

function makeRes() {
  const res = {
    locals: { owner: '12345' },
    status: vi.fn(),
    json: vi.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

describe('ApkgController.getImportStatus progress', () => {
  it('parses the x/y notes message of a processing job into progress', async () => {
    const controller = buildController({
      id: 'job-1',
      status: 'processing',
      job_reason_failure: '16/20 notes',
    });
    const res = makeRes();

    await controller.getImportStatus(
      { params: { jobId: 'job-1' } } as unknown as Request,
      res as unknown as Response
    );

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'processing',
        progress: { imported: 16, total_notes: 20 },
        status_text: null,
      })
    );
  });
});
