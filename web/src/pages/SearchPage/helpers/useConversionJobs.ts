import { useEffect, useRef, useState } from 'react';
import type JobResponse from '@server/types/JobResponse';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { pollWhileVisible } from '../../../lib/polling';

export const FAST_POLL_MS = 5000;
export const SLOW_POLL_MS = 30000;
export const FAST_CHECKS = 24;
export const MAX_CHECKS = 40;

export type FinishedJobStatus = 'done' | 'failed' | 'cancelled' | 'interrupted';
export type ConversionOutcome = FinishedJobStatus | 'removed';

const FINISHED_JOB_STATUSES: ReadonlySet<string> = new Set<FinishedJobStatus>([
  'done',
  'failed',
  'cancelled',
  'interrupted',
]);

function isFinished(status: string): status is FinishedJobStatus {
  return FINISHED_JOB_STATUSES.has(status);
}

interface ConversionJobsState {
  running: ReadonlyMap<string, number | null>;
  outcomes: ReadonlyMap<string, ConversionOutcome>;
  cueRunning: boolean;
  checksStopped: boolean;
  rechecking: ReadonlySet<string>;
  recheckNow: boolean;
  round: number;
}

const INITIAL_STATE: ConversionJobsState = {
  running: new Map(),
  outcomes: new Map(),
  cueRunning: false,
  checksStopped: false,
  rechecking: new Set(),
  recheckNow: false,
  round: 0,
};

function jobOfPage(
  jobs: JobResponse[],
  pageId: string,
  jobId: number | null
): JobResponse | undefined {
  if (jobId == null) return jobs.find((job) => job.object_id === pageId);
  return jobs.find((job) => job.id === jobId);
}

function settle(
  previous: ConversionJobsState,
  jobs: JobResponse[]
): ConversionJobsState {
  const running = new Map(previous.running);
  const outcomes = new Map(previous.outcomes);
  let changed = false;
  for (const [pageId, jobId] of previous.running) {
    const job = jobOfPage(jobs, pageId, jobId);
    if (job == null) {
      running.delete(pageId);
      outcomes.set(pageId, 'removed');
      changed = true;
    } else if (isFinished(job.status)) {
      running.delete(pageId);
      outcomes.set(pageId, job.status);
      changed = true;
    }
  }
  const cueRunning =
    previous.cueRunning && !jobs.every((job) => isFinished(job.status));
  if (!changed && cueRunning === previous.cueRunning) return previous;
  return { ...previous, running, outcomes, cueRunning };
}

function isWatching(state: ConversionJobsState): boolean {
  return state.running.size > 0 || state.cueRunning;
}

function stopChecking(state: ConversionJobsState): ConversionJobsState {
  if (state.checksStopped || !isWatching(state)) return state;
  return { ...state, checksStopped: true, rechecking: new Set() };
}

export default function useConversionJobs(freePlan: boolean) {
  const [state, setState] = useState(INITIAL_STATE);
  const watching = isWatching(state);
  const latestState = useRef(state);

  useEffect(() => {
    latestState.current = state;
  });

  useEffect(() => {
    if (!watching) return undefined;
    let mounted = true;
    let lastKnown = latestState.current;
    let checksMade = 0;
    let stopTimer = () => {};
    const checkJobs = () => {
      checksMade += 1;
      const isLastCheck = checksMade >= MAX_CHECKS;
      if (isLastCheck) {
        stopTimer();
      } else if (checksMade === FAST_CHECKS) {
        stopTimer();
        stopTimer = pollWhileVisible(checkJobs, SLOW_POLL_MS);
      }
      get2ankiApi()
        .getJobs()
        .then((jobs) => {
          if (!mounted) return;
          lastKnown = settle(lastKnown, jobs);
          if (!isWatching(lastKnown)) stopTimer();
          setState((previous) => {
            const settled = settle(previous, jobs);
            return isLastCheck ? stopChecking(settled) : settled;
          });
        })
        .catch(() => {
          if (mounted && isLastCheck) setState(stopChecking);
        });
    };
    stopTimer = pollWhileVisible(checkJobs, FAST_POLL_MS);
    if (lastKnown.recheckNow) checkJobs();
    return () => {
      mounted = false;
      stopTimer();
    };
  }, [watching, state.round]);

  const markQueued = (pageId: string, jobId: number | null) =>
    setState((previous) => {
      const running = new Map(previous.running);
      const outcomes = new Map(previous.outcomes);
      running.set(pageId, jobId);
      outcomes.delete(pageId);
      const rechecking = new Set(previous.rechecking);
      rechecking.delete(pageId);
      return {
        running,
        outcomes,
        cueRunning: previous.cueRunning || freePlan,
        checksStopped: false,
        rechecking,
        recheckNow: false,
        round: previous.round + 1,
      };
    });

  const checkAgain = () =>
    setState((previous) => ({
      ...previous,
      checksStopped: false,
      rechecking: new Set(previous.running.keys()),
      recheckNow: true,
      round: previous.round + 1,
    }));

  const markRefusedOneAtATime = () =>
    setState((previous) => ({
      ...previous,
      cueRunning: true,
      checksStopped: false,
      recheckNow: false,
      round: previous.round + 1,
    }));

  return {
    conversionRunning: state.cueRunning,
    outcomeOf: (pageId: string) => state.outcomes.get(pageId),
    checksStoppedFor: (pageId: string) =>
      state.checksStopped && state.running.has(pageId),
    recheckingFor: (pageId: string) =>
      state.rechecking.has(pageId) && state.running.has(pageId),
    checkAgain,
    markQueued,
    markRefusedOneAtATime,
  };
}
