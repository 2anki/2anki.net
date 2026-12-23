import type JobRepository from '../../data_layer/JobRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type Jobs from '../../data_layer/public/Jobs';
import type { ConversionWorkerRequest } from '../../lib/conversionRequestTypes';
import { cardAllowanceFor } from '../../lib/limits';
import {
  isConversionChildCrashedError,
  isWorkerTerminationError,
  NOTION_RESUMING_REASON,
  WORKER_INTERRUPTED_REASON,
} from '../../lib/workerTermination';
import { CheckJobLimitUseCase } from './CheckJobLimitUseCase';
import {
  CONVERSION_PROCESS_CRASHED_REASON,
  jobFailureReasonFromError,
} from './jobFailureReason';
import { trackJobOutcome } from './jobOutcomes';
import type { ResolveOwnerPayingUseCase } from './ResolveOwnerPayingUseCase';

export const RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;
export const MAX_RESUMES_PER_PASS = 10;

const LOG_PREFIX = '[jobs/resume]';

export function isResumableNotionRequest(
  request: ConversionWorkerRequest
): boolean {
  return (
    request.frontField == null &&
    request.backField == null &&
    request.rescueRule == null &&
    request.wallSplitArm == null
  );
}

export interface ResumeSummary {
  resumed: number;
  refused: number;
  expired: number;
}

interface ResumeDeps {
  jobs: JobRepository;
  users: Pick<UsersRepository, 'getCardUsage'>;
  paying: Pick<ResolveOwnerPayingUseCase, 'execute'>;
  dispatch: (request: ConversionWorkerRequest) => Promise<void>;
}

type RefusalReason = 'monthly_limit' | 'free_plan_one_at_a_time' | 'error';

export class ResumeInterruptedNotionJobsUseCase {
  constructor(private readonly deps: ResumeDeps) {}

  async execute(now: Date): Promise<ResumeSummary> {
    const interruptedSince = new Date(now.getTime() - RESUME_WINDOW_MS);
    let resumed = 0;
    let refused = 0;
    for (let pass = 0; pass < MAX_RESUMES_PER_PASS; pass += 1) {
      const job = await this.deps.jobs.claimResumableNotionJob(
        NOTION_RESUMING_REASON,
        interruptedSince,
        now
      );
      if (job == null) {
        break;
      }
      if (await this.resume(job, now)) {
        resumed += 1;
      } else {
        refused += 1;
      }
    }
    const expired = await this.deps.jobs.expireResumableNotionJobs(
      NOTION_RESUMING_REASON,
      WORKER_INTERRUPTED_REASON,
      now
    );
    const summary = { resumed, refused, expired };
    console.info(`${LOG_PREFIX} Notion jobs interrupted by a restart`, summary);
    return summary;
  }

  private async resume(job: Jobs, now: Date): Promise<boolean> {
    try {
      const isPaying = await this.deps.paying.execute(job.owner, now);
      const refusal = isPaying ? null : await this.freePlanRefusal(job.owner);
      if (refusal != null) {
        await this.refuse(job, refusal);
        return false;
      }
      const request = this.requestFor(job, isPaying);
      console.info(`${LOG_PREFIX} resumed`, {
        jobId: job.id,
        owner: job.owner,
        pageId: job.object_id,
      });
      trackJobOutcome(
        this.deps.dispatch(request).catch((err: unknown) =>
          this.endResumedRun(job, err).catch((writeError: unknown) => {
            console.error(`${LOG_PREFIX} could not record the resumed run`, {
              jobId: job.id,
              error: writeError,
            });
          })
        )
      );
      return true;
    } catch (error) {
      console.error(`${LOG_PREFIX} could not resume`, {
        jobId: job.id,
        error,
      });
      try {
        await this.refuse(job, 'error');
      } catch (writeError) {
        console.error(`${LOG_PREFIX} could not record the refusal`, {
          jobId: job.id,
          error: writeError,
        });
      }
      return false;
    }
  }

  private async freePlanRefusal(owner: string): Promise<RefusalReason | null> {
    const { remaining } = cardAllowanceFor(
      await this.deps.users.getCardUsage(owner)
    );
    if (remaining <= 0) {
      return 'monthly_limit';
    }
    const withinJobLimit = await new CheckJobLimitUseCase(
      this.deps.jobs
    ).execute({ owner, maxJobs: 1 });
    return withinJobLimit ? null : 'free_plan_one_at_a_time';
  }

  private requestFor(job: Jobs, isPaying: boolean): ConversionWorkerRequest {
    return {
      id: job.object_id,
      owner: job.owner,
      ...(job.type == null || job.type === 'conversion'
        ? {}
        : { type: job.type }),
      title: job.title ?? 'Untitled',
      jobDbId: job.id,
      isPaying,
    };
  }

  private async refuse(job: Jobs, reason: RefusalReason): Promise<void> {
    console.info(`${LOG_PREFIX} refused`, { jobId: job.id, reason });
    await this.deps.jobs.updateJobStatus(
      job.object_id,
      job.owner,
      'interrupted',
      WORKER_INTERRUPTED_REASON
    );
  }

  private async endResumedRun(job: Jobs, err: unknown): Promise<void> {
    if (isWorkerTerminationError(err)) {
      console.info(`${LOG_PREFIX} resumed run interrupted again`, {
        jobId: job.id,
      });
      await this.deps.jobs.updateJobStatus(
        job.object_id,
        job.owner,
        'interrupted',
        WORKER_INTERRUPTED_REASON
      );
      return;
    }
    console.error(`${LOG_PREFIX} resumed run failed`, {
      jobId: job.id,
      error: err,
    });
    await this.deps.jobs.updateJobStatus(
      job.object_id,
      job.owner,
      'failed',
      isConversionChildCrashedError(err)
        ? CONVERSION_PROCESS_CRASHED_REASON
        : jobFailureReasonFromError(err, job.object_id)
    );
  }
}
