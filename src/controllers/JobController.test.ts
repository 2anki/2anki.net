import { vi, type Mock } from 'vitest';
import express from 'express';
import JobController from './JobController';
import JobService from '../services/JobService';
import DeleteJobUseCase from '../usecases/jobs/DeleteJobUseCase';
import * as getOwnerModule from '../lib/User/getOwner';
import {
  CONVERSION_PROCESS_CRASHED_REASON,
  EMPTY_DECK_FAILURE_REASON,
} from '../usecases/jobs/jobFailureReason';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from '../infrastracture/adapters/fileConversion/convertPDFToImages';

describe('JobController', () => {
  let jobService: JobService;
  let deleteJobUseCase: DeleteJobUseCase;
  let jobController: JobController;
  let req: Partial<express.Request>;
  let res: Partial<express.Response>;

  beforeEach(() => {
    jobService = {
      getJobsByOwner: vi.fn(),
      deleteJobById: vi.fn(),
      findJobByObjectId: vi.fn(),
      getConversionReport: vi.fn(),
    } as unknown as JobService;
    deleteJobUseCase = {
      execute: vi.fn(),
    } as unknown as DeleteJobUseCase;
    jobController = new JobController(jobService, deleteJobUseCase);
    req = { params: { id: '123' } };
    res = {
      send: vi.fn(),
      status: vi.fn().mockReturnThis(),
      redirect: vi.fn(),
      json: vi.fn(),
    };
    vi.spyOn(getOwnerModule, 'getOwner').mockReturnValue('owner1');
  });

  it('should get jobs by owner and send them', async () => {
    const mockJobs = [
      { id: 1, title: 'job1', download_key: null },
      { id: 2, title: 'job2', download_key: null },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    expect(jobService.getJobsByOwner).toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith([
      {
        id: 1,
        title: 'job1',
        download_key: null,
        restartable: true,
        empty_back_count: 0,
        cherry_skipped_count: 0,
        back_fetch_failed_count: 0,
      },
      {
        id: 2,
        title: 'job2',
        download_key: null,
        restartable: true,
        empty_back_count: 0,
        cherry_skipped_count: 0,
        back_fetch_failed_count: 0,
      },
    ]);
  });

  it('serves the empty-toggle count from the stored report without the report itself', async () => {
    const mockJobs = [
      {
        id: 7,
        title: 'Thin Notion deck',
        object_id: 'notion-page-uuid',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        card_count: 9,
        download_key: 'thin.apkg',
        conversion_report: {
          summary: { blocks_seen: 23, cards_created: 9, blocks_skipped: 14 },
          entries: [
            {
              stage: 'card',
              reason_code: 'empty_back',
              human_reason: 'Toggle had no answer inside',
              count: 14,
            },
          ],
        },
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent.empty_back_count).toBe(14);
    expect(sent).not.toHaveProperty('conversion_report');
  });

  it('serves the count of answers that did not load apart from empty answers', async () => {
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 9,
        title: 'Deck with a timeout',
        object_id: 'notion-page-uuid',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        card_count: 4,
        download_key: 'partial.apkg',
        conversion_report: {
          summary: { blocks_seen: 6, cards_created: 4, blocks_skipped: 2 },
          entries: [
            {
              stage: 'card',
              reason_code: 'back_fetch_failed',
              human_reason: "Answers that couldn't be loaded from Notion",
              count: 2,
            },
          ],
        },
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent.back_fetch_failed_count).toBe(2);
    expect(sent.empty_back_count).toBe(0);
  });

  it('keeps the run start time out of the jobs list', async () => {
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 8,
        title: 'Rerun deck',
        object_id: 'notion-page-uuid',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        download_key: 'rerun.apkg',
        started_at: new Date('2026-06-10T12:00:00.000Z'),
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent).toMatchObject({ id: 8, status: 'done' });
    expect(sent).not.toHaveProperty('started_at');
  });

  it.each([
    ['claude', PDF_EXCEEDS_MAX_PAGE_LIMIT, false],
    ['claude', CONVERSION_PROCESS_CRASHED_REASON, true],
    ['page', PDF_EXCEEDS_MAX_PAGE_LIMIT, true],
    ['upload', CONVERSION_PROCESS_CRASHED_REASON, false],
  ])(
    'serves restartable for a failed %s job whose reason is %s as %s',
    async (type, reason, restartable) => {
      (jobService.getJobsByOwner as Mock).mockResolvedValue([
        {
          id: 9,
          title: 'Long PDF',
          object_id: 'claude-job-uuid',
          status: 'failed',
          owner: 'owner1',
          type,
          job_reason_failure: reason,
          download_key: null,
        },
      ]);
      await jobController.getJobsByOwner(
        req as express.Request,
        res as express.Response
      );
      const [sent] = (res.send as Mock).mock.calls[0][0];
      expect(sent).toMatchObject({ id: 9, restartable });
    }
  );

  it('serves the rescue offer stored on a failed Notion job', async () => {
    const offer = {
      rule: 'paragraphs',
      cards: 4,
      sample: [{ front: 'Osmosis', back: 'Osmosis moves water.' }],
    };
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 8,
        object_id: 'notion-page-uuid',
        status: 'failed',
        type: 'page',
        job_reason_failure: EMPTY_DECK_FAILURE_REASON,
        conversion_report: { rescue_candidates: [offer] },
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent.rescue_candidates).toEqual([offer]);
    expect(sent).not.toHaveProperty('conversion_report');
  });

  it('serves no page range from a failed job whose stored report still carries one', async () => {
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 9,
        object_id: 'upload-uuid',
        status: 'failed',
        type: 'upload',
        job_reason_failure: "'30-12' goes backwards.",
        conversion_report: {
          page_range: {
            reason: 'backwards',
            part: '30-12',
            lower: 12,
            upper: 30,
          },
          page_range_reason: "'30-12' goes backwards.",
        },
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent).not.toHaveProperty('page_range');
    expect(sent.job_reason_failure).toBe("'30-12' goes backwards.");
    expect(sent).not.toHaveProperty('conversion_report');
  });

  it('serves no stale offer when a re-run failed for another reason', async () => {
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 10,
        object_id: 'notion-page-uuid',
        status: 'failed',
        type: 'page',
        job_reason_failure: CONVERSION_PROCESS_CRASHED_REASON,
        conversion_report: {
          rescue_candidates: [{ rule: 'paragraphs', cards: 4 }],
        },
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent).not.toHaveProperty('rescue_candidates');
  });

  it('serves no rescue offer once the job is no longer failed', async () => {
    (jobService.getJobsByOwner as Mock).mockResolvedValue([
      {
        id: 9,
        object_id: 'notion-page-uuid',
        status: 'step2_creating_flashcards',
        type: 'page',
        conversion_report: {
          rescue_candidates: [{ rule: 'paragraphs', cards: 4 }],
        },
      },
    ]);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const [sent] = (res.send as Mock).mock.calls[0][0];
    expect(sent).not.toHaveProperty('rescue_candidates');
  });

  it('passes job_reason_failure through for a done Notion job', async () => {
    const truncationPayload = JSON.stringify({
      code: 'notion_truncated',
      blocks_converted: 100,
      sub_deck_rules_skipped: false,
    });
    const mockJobs = [
      {
        id: 5,
        title: 'Long Notion Page',
        object_id: 'notion-page-uuid',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        job_reason_failure: truncationPayload,
        download_key: 'abc123.apkg',
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const sent = (res.send as Mock).mock.calls[0][0] as Array<{
      job_reason_failure: string | null;
    }>;
    expect(sent[0].job_reason_failure).toBe(truncationPayload);
  });

  it('exposes download_key for a done Notion job with a matching upload', async () => {
    const mockJobs = [
      {
        id: 1,
        title: 'Notion Deck',
        object_id: 'notion-page-uuid',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        download_key: 'abc123.apkg',
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const sent = (res.send as Mock).mock.calls[0][0] as Array<{
      download_key: string | null;
    }>;
    expect(sent[0].download_key).toBe('abc123.apkg');
  });

  it('returns download_key for a done upload job with a matching upload', async () => {
    const mockJobs = [
      {
        id: 2,
        title: 'Upload Deck',
        object_id: 'upload-obj-id',
        status: 'done',
        owner: 'owner1',
        type: 'claude',
        download_key: 'upload-key.apkg',
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const sent = (res.send as Mock).mock.calls[0][0] as Array<{
      download_key: string | null;
    }>;
    expect(sent[0].download_key).toBe('upload-key.apkg');
  });

  it('returns download_key: null for an in-progress job', async () => {
    const mockJobs = [
      {
        id: 3,
        title: 'In Progress',
        object_id: 'in-progress-obj',
        status: 'started',
        owner: 'owner1',
        type: 'page',
        download_key: null,
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobs);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const sent = (res.send as Mock).mock.calls[0][0] as Array<{
      download_key: string | null;
    }>;
    expect(sent[0].download_key).toBeNull();
  });

  it('cross-owner guard: user A does not receive user B download_key for same object_id', async () => {
    const mockJobsForOwner1 = [
      {
        id: 4,
        title: 'Shared Object',
        object_id: 'shared-obj-id',
        status: 'done',
        owner: 'owner1',
        type: 'page',
        download_key: null,
      },
    ];
    (jobService.getJobsByOwner as Mock).mockResolvedValue(mockJobsForOwner1);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    const sent = (res.send as Mock).mock.calls[0][0] as Array<{
      download_key: string | null;
    }>;
    expect(sent[0].download_key).toBeNull();
  });

  it('should delegate delete to the use case and send 200', async () => {
    (deleteJobUseCase.execute as Mock).mockResolvedValue(undefined);
    await jobController.deleteJobByOwner(
      req as express.Request,
      res as express.Response
    );
    expect(deleteJobUseCase.execute).toHaveBeenCalledWith('123', 'owner1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalled();
  });

  it('should handle error in deleteJobByOwner', async () => {
    (deleteJobUseCase.execute as Mock).mockRejectedValue(new Error('fail'));
    await jobController.deleteJobByOwner(
      req as express.Request,
      res as express.Response
    );
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalled();
  });

  it('should handle job in progress error with 409 status', async () => {
    (deleteJobUseCase.execute as Mock).mockRejectedValue(
      new Error('Cannot delete job while it is in progress')
    );
    await jobController.deleteJobByOwner(
      req as express.Request,
      res as express.Response
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Cannot delete job while it is in progress',
    });
  });

  it('should redirect to login if owner is missing when getting jobs', async () => {
    (getOwnerModule.getOwner as Mock).mockReturnValue(undefined);
    await jobController.getJobsByOwner(
      req as express.Request,
      res as express.Response
    );
    expect(res.redirect).toHaveBeenCalledWith('/login');
    expect(res.send).not.toHaveBeenCalled();
  });

  describe('getJobReport', () => {
    const report = {
      summary: { blocks_seen: 52, cards_created: 34, blocks_skipped: 3 },
      entries: [
        {
          stage: 'card',
          reason_code: 'empty_back',
          human_reason: 'Cards whose back came out empty',
          count: 3,
        },
      ],
    };

    beforeEach(() => {
      req = { params: { jobId: 'job-object-id' } };
    });

    it('sends the typed report for the owner job', async () => {
      (jobService.getConversionReport as Mock).mockResolvedValue({
        jobExists: true,
        report,
      });

      await jobController.getJobReport(
        req as express.Request,
        res as express.Response
      );

      expect(jobService.getConversionReport).toHaveBeenCalledWith(
        'job-object-id',
        'owner1'
      );
      expect(res.json).toHaveBeenCalledWith(report);
    });

    it('responds 404 when the job does not exist for this owner', async () => {
      (jobService.getConversionReport as Mock).mockResolvedValue({
        jobExists: false,
        report: null,
      });

      await jobController.getJobReport(
        req as express.Request,
        res as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Job not found' });
    });

    it('responds 404 when the job has no stored report', async () => {
      (jobService.getConversionReport as Mock).mockResolvedValue({
        jobExists: true,
        report: null,
      });

      await jobController.getJobReport(
        req as express.Request,
        res as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        error: 'No report for this job',
      });
    });
  });
});
