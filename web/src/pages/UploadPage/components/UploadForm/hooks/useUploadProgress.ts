import { useCallback, useEffect, useRef, useState } from 'react';

import type { UploadByteProgress } from '../helpers/sendUpload';
import {
  addUploadSample,
  rememberUploadView,
  sameUploadView,
  startUploadRun,
  viewUploadProgress,
  type UploadProgressView,
  type UploadRun,
} from '../helpers/uploadProgressView';

const REFRESH_EVERY_MS = 500;

export interface UploadProgressTracker {
  view: UploadProgressView | null;
  // True from the first time this upload's progress was shown until the
  // upload ends, so the wait for the answer can say the upload is done.
  wasShown: boolean;
  begin: (expectedBytes: number) => void;
  report: (progress: UploadByteProgress) => void;
  end: () => void;
  current: () => UploadProgressView | null;
}

export function useUploadProgress(): UploadProgressTracker {
  const runRef = useRef<UploadRun | null>(null);
  const [running, setRunning] = useState(false);
  const [view, setView] = useState<UploadProgressView | null>(null);
  const [wasShown, setWasShown] = useState(false);

  const current = useCallback((): UploadProgressView | null => {
    const run = runRef.current;
    return run == null ? null : viewUploadProgress(run, Date.now());
  }, []);

  const refresh = useCallback(() => {
    const run = runRef.current;
    const next = run == null ? null : viewUploadProgress(run, Date.now());
    if (run != null && next != null) {
      rememberUploadView(run, next);
      setWasShown(true);
    }
    setView((shown) => (sameUploadView(shown, next) ? shown : next));
  }, []);

  const begin = useCallback((expectedBytes: number) => {
    runRef.current = startUploadRun(Date.now(), expectedBytes);
    setView(null);
    setWasShown(false);
    setRunning(true);
  }, []);

  const report = useCallback(
    (progress: UploadByteProgress) => {
      const run = runRef.current;
      if (run == null) return;
      run.totalBytes = progress.totalBytes;
      addUploadSample(run, {
        atMs: Date.now(),
        sentBytes: progress.sentBytes,
      });
      if (progress.sentBytes >= progress.totalBytes) refresh();
    },
    [refresh]
  );

  const end = useCallback(() => {
    runRef.current = null;
    setView(null);
    setWasShown(false);
    setRunning(false);
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, REFRESH_EVERY_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  return { view, wasShown, begin, report, end, current };
}
