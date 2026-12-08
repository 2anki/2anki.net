export interface UploadSample {
  atMs: number;
  sentBytes: number;
}

export interface UploadRun {
  startedAtMs: number;
  totalBytes: number;
  samples: UploadSample[];
}

export interface UploadProgressView {
  percent: number;
  sentBytes: number;
  totalBytes: number;
  secondsLeft: number | null;
  stalled: boolean;
  tooSlowToFinish: boolean;
}

// The server ends a request that has not finished arriving after this long
// (REQUEST_TIMEOUT_MS in src/lib/httpServerTimeouts.ts).
export const UPLOAD_TIME_LIMIT_SECONDS = 900;

export const SHOW_UPLOAD_PROGRESS_AFTER_MS = 1500;
const SPEED_WINDOW_MS = 10_000;
const MIN_SPEED_WINDOW_MS = 3000;
const STALLED_AFTER_MS = 10_000;
const JUDGE_TOO_SLOW_AFTER_MS = 15_000;

export function addUploadSample(run: UploadRun, sample: UploadSample): void {
  const last = run.samples.at(-1);
  if (last != null && sample.sentBytes <= last.sentBytes) return;
  run.samples.push(sample);
  const oldestKept = sample.atMs - SPEED_WINDOW_MS;
  while (run.samples.length > 2 && run.samples[1].atMs <= oldestKept) {
    run.samples.shift();
  }
}

function bytesPerSecond(run: UploadRun, nowMs: number): number | null {
  const first = run.samples[0] ?? { atMs: run.startedAtMs, sentBytes: 0 };
  const last = run.samples.at(-1);
  if (last == null) return null;
  const spanMs = nowMs - first.atMs;
  if (spanMs < MIN_SPEED_WINDOW_MS) return null;
  const bytes = last.sentBytes - first.sentBytes;
  if (bytes <= 0) return null;
  return (bytes * 1000) / spanMs;
}

// Null while there is nothing worth showing: before the upload has run long
// enough to tell it is slow, before the browser has reported any bytes sent,
// and once every byte has been sent.
export function viewUploadProgress(
  run: UploadRun,
  nowMs: number
): UploadProgressView | null {
  const elapsedMs = nowMs - run.startedAtMs;
  if (elapsedMs < SHOW_UPLOAD_PROGRESS_AFTER_MS || run.totalBytes <= 0) {
    return null;
  }
  const last = run.samples.at(-1);
  if (last == null) return null;
  const sentBytes = Math.min(last.sentBytes, run.totalBytes);
  if (sentBytes >= run.totalBytes) return null;
  const stalled = nowMs - last.atMs >= STALLED_AFTER_MS;
  const speed = stalled ? null : bytesPerSecond(run, nowMs);
  const secondsLeft =
    speed == null ? null : Math.ceil((run.totalBytes - sentBytes) / speed);
  const tooSlowToFinish =
    secondsLeft != null &&
    elapsedMs >= JUDGE_TOO_SLOW_AFTER_MS &&
    elapsedMs / 1000 + secondsLeft > UPLOAD_TIME_LIMIT_SECONDS;
  return {
    percent: Math.min(99, Math.floor((sentBytes * 100) / run.totalBytes)),
    sentBytes,
    totalBytes: run.totalBytes,
    secondsLeft,
    stalled,
    tooSlowToFinish,
  };
}
