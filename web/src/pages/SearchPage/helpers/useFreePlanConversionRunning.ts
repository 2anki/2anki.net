import { useEffect, useState } from 'react';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { pollWhileVisible } from '../../../lib/polling';

export const RUNNING_CONVERSION_POLL_MS = 5000;

const TERMINAL_JOB_STATUSES = new Set([
  'done',
  'failed',
  'cancelled',
  'interrupted',
]);

function keepCueUntilNextCheck() {
  return undefined;
}

export default function useFreePlanConversionRunning(freePlan: boolean) {
  const [conversionRunning, setConversionRunning] = useState(false);
  const watching = freePlan && conversionRunning;

  useEffect(() => {
    if (!watching) return undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      stopPolling();
    };
    const checkJobs = () => {
      if (stopped) return;
      get2ankiApi()
        .getJobs()
        .then((jobs) => {
          const allSettled = jobs.every((job) =>
            TERMINAL_JOB_STATUSES.has(job.status)
          );
          if (stopped || !allSettled) return;
          stop();
          setConversionRunning(false);
        })
        .catch(keepCueUntilNextCheck);
    };
    const stopPolling = pollWhileVisible(checkJobs, RUNNING_CONVERSION_POLL_MS);
    return stop;
  }, [watching]);

  return {
    conversionRunning: watching,
    markConversionRunning: () => setConversionRunning(true),
  };
}
