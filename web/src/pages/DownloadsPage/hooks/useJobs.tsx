import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorHandlerType } from '../../../components/errors/helpers/getErrorMessage';

import Backend from '../../../lib/backend';
import {
  isTabHidden,
  keepIfUnchanged,
  pollWhileVisible,
} from '../../../lib/polling';
import { UserNotice } from '../../../lib/errors/UserNotice';
import { track } from '../../../lib/analytics/track';
import {
  isOneAtATimeRefusalResponse,
  ONE_AT_A_TIME_NOTICE_KEY,
} from '../../../lib/limits/oneAtATimeRefusal';
import {
  AI_CREDITS_BUSY_WARNING_CODE,
  AI_GIFT_BUSY_WARNING_CODE,
} from '../../UploadPage/components/UploadForm/uploadResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type JobResponse from '@server/types/JobResponse';

export interface RestartUiState {
  inFlight: boolean;
  exhausted: boolean;
  expired: boolean;
}

interface UseJobsResult {
  jobs: JobResponse[];
  deleteJob: (id: JobsId) => Promise<boolean>;
  restartJob: (job: JobResponse) => Promise<void>;
  refreshJobs: () => Promise<void>;
  lastFetchedAt: Date | null;
  restartUi: Record<string, RestartUiState>;
}

function statusOf(error: unknown): number | undefined {
  if (error != null && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return undefined;
}

function codeOf(error: unknown): string | undefined {
  if (error != null && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function isTransientPollError(error: unknown): boolean {
  const status = statusOf(error);
  if (status == null) return false;
  return status === 0 || status >= 500;
}

const TERMINAL_NON_FAILED = new Set(['done', 'cancelled', 'interrupted']);

export default function useJobs(
  backend: Backend,
  setError: ErrorHandlerType
): UseJobsResult {
  const { t } = useTranslation(['downloadsx', 'aiGift', 'chat']);
  const [jobs, setJobs] = useState<JobResponse[]>([]);
  const [lastFetchedAt, setLastFetchedAt] = useState<Date | null>(null);
  const [isWarmup, setIsWarmup] = useState(true);
  const [restartUi, setRestartUi] = useState<Record<string, RestartUiState>>(
    {}
  );
  // Refs, not state: the polling interval closes over one render's fetchJobs,
  // and a second click must be rejected synchronously, before React re-renders.
  const restartWatch = useRef(new Map<string, string | null>());
  const restartInFlight = useRef(new Set<string>());

  useEffect(() => {
    const t = setTimeout(() => setIsWarmup(false), 15000);
    return () => clearTimeout(t);
  }, []);

  function patchRestartUi(objectId: string, patch: Partial<RestartUiState>) {
    setRestartUi((prev) => {
      const current = prev[objectId] ?? {
        inFlight: false,
        exhausted: false,
        expired: false,
      };
      return { ...prev, [objectId]: { ...current, ...patch } };
    });
  }

  // A restart the server accepted (202) has already claimed the job, so any
  // later poll that shows it failed again is the restart's own outcome. The
  // same failure reason twice in a row means retrying cannot help.
  function settleWatchedRestarts(active: JobResponse[]) {
    for (const [objectId, reason] of restartWatch.current) {
      const job = active.find((j) => j.object_id === objectId);
      if (!job || TERMINAL_NON_FAILED.has(job.status)) {
        restartWatch.current.delete(objectId);
        continue;
      }
      if (job.status !== 'failed') continue;
      restartWatch.current.delete(objectId);
      if (job.job_reason_failure === reason) {
        patchRestartUi(objectId, { exhausted: true });
        track('restart_exhausted_notice_shown');
      }
    }
  }

  async function fetchJobs() {
    try {
      const active = await backend.getJobs();
      setJobs((previous) => keepIfUnchanged(previous, active));
      setLastFetchedAt(new Date());
      settleWatchedRestarts(active);
    } catch (error) {
      if (isTransientPollError(error)) return;
      setError(error);
    }
  }

  async function deleteJob(id: JobsId): Promise<boolean> {
    try {
      await backend.deleteJob(id);
      setJobs((prev) => prev.filter((job) => job.id !== id));
      return true;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('Cannot delete job while it is in progress')
      ) {
        setError(new UserNotice(t('jobs.deleteInProgress')));
      } else {
        setError(error);
      }
      return false;
    }
  }

  async function restartJob(job: JobResponse) {
    if (job.type !== 'claude') {
      try {
        const response = await backend.convert(
          job.object_id,
          job.type,
          job.title
        );
        if (await isOneAtATimeRefusalResponse(response)) {
          setError(new UserNotice(t(ONE_AT_A_TIME_NOTICE_KEY)));
        }
        await fetchJobs();
      } catch (error) {
        setError(error);
      }
      return;
    }

    const objectId = job.object_id;
    if (restartInFlight.current.has(objectId)) return;
    restartInFlight.current.add(objectId);
    patchRestartUi(objectId, { inFlight: true });
    restartWatch.current.set(objectId, job.job_reason_failure ?? null);
    try {
      await backend.restartClaudeJob(objectId);
      await fetchJobs();
    } catch (error) {
      restartWatch.current.delete(objectId);
      if (statusOf(error) === 409 && codeOf(error) === 'workspace_gone') {
        patchRestartUi(objectId, { expired: true });
      } else if (
        statusOf(error) === 409 &&
        codeOf(error) === 'already_running'
      ) {
        await fetchJobs();
      } else if (
        statusOf(error) === 409 &&
        codeOf(error) === AI_GIFT_BUSY_WARNING_CODE
      ) {
        setError(new UserNotice(t('aiGift:busyRestart')));
      } else if (
        statusOf(error) === 409 &&
        codeOf(error) === AI_CREDITS_BUSY_WARNING_CODE
      ) {
        setError(new UserNotice(t('aicredits:busyRestart')));
      } else if (
        statusOf(error) === 409 &&
        codeOf(error) === 'ai_provider_unavailable'
      ) {
        setError(new UserNotice(t('chat:errors.aiProviderUnavailable')));
      } else if (
        statusOf(error) === 409 &&
        codeOf(error) === 'ai_provider_changed'
      ) {
        setError(new UserNotice(t('chat:errors.aiProviderChanged')));
      } else {
        setError(error);
      }
    } finally {
      restartInFlight.current.delete(objectId);
      patchRestartUi(objectId, { inFlight: false });
    }
  }

  const hasActiveJobs = jobs.some(
    (j) => !['done', 'failed', 'cancelled', 'interrupted'].includes(j.status)
  );

  useEffect(() => {
    if (!isTabHidden()) fetchJobs();
    const intervalMs = hasActiveJobs || isWarmup ? 3000 : 10000;
    return pollWhileVisible(fetchJobs, intervalMs);
  }, [backend, hasActiveJobs, isWarmup]);

  return {
    jobs,
    deleteJob,
    restartJob,
    refreshJobs: fetchJobs,
    lastFetchedAt,
    restartUi,
  };
}
