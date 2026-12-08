export interface UploadSample {
  atMs: number;
  sentBytes: number;
}

export interface UploadRun {
  startedAtMs: number;
  totalBytes: number;
  samples: UploadSample[];
  // What the screen has already told the user about this upload, so a later
  // view does not take it back: see rememberUploadView.
  firstShownPercent: number | null;
  judgedTooSlow: boolean;
}

export interface UploadProgressView {
  percent: number;
  // The share a screen reader is told: the real share when the progress first
  // appears, then each quarter as it is passed.
  announcedPercent: number;
  sentBytes: number;
  totalBytes: number;
  secondsLeft: number | null;
  stalled: boolean;
  tooSlowToFinish: boolean;
}

// The server ends a request that has not finished arriving after this long
// (REQUEST_TIMEOUT_MS in src/lib/httpServerTimeouts.ts). The Russian and
// Polish uploadTooSlow strings spell the noun for 15 minutes, so a new value
// needs those two strings checked.
export const UPLOAD_TIME_LIMIT_SECONDS = 900;

export const SHOW_UPLOAD_PROGRESS_AFTER_MS = 1500;
const SPEED_WINDOW_MS = 10_000;
const MIN_SPEED_WINDOW_MS = 3000;
const STALLED_AFTER_MS = 10_000;
const JUDGE_TOO_SLOW_AFTER_MS = 15_000;
const ANNOUNCE_EVERY_PERCENT = 25;

// An upload called too slow is let off once it would finish in this share of
// the limit.
const BACK_IN_TIME_SHARE = 0.8;

export function startUploadRun(
  startedAtMs: number,
  totalBytes: number
): UploadRun {
  return {
    startedAtMs,
    totalBytes,
    samples: [],
    firstShownPercent: null,
    judgedTooSlow: false,
  };
}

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
  const secondsInAll =
    secondsLeft == null ? null : elapsedMs / 1000 + secondsLeft;
  const tooSlowNow =
    secondsInAll != null &&
    elapsedMs >= JUDGE_TOO_SLOW_AFTER_MS &&
    secondsInAll > UPLOAD_TIME_LIMIT_SECONDS;
  const stillTooSlow =
    run.judgedTooSlow &&
    (secondsInAll == null ||
      secondsInAll > UPLOAD_TIME_LIMIT_SECONDS * BACK_IN_TIME_SHARE);
  const percent = Math.min(99, Math.floor((sentBytes * 100) / run.totalBytes));
  const quarter =
    Math.floor(percent / ANNOUNCE_EVERY_PERCENT) * ANNOUNCE_EVERY_PERCENT;
  return {
    percent,
    announcedPercent: Math.max(run.firstShownPercent ?? percent, quarter),
    sentBytes,
    totalBytes: run.totalBytes,
    secondsLeft,
    stalled,
    tooSlowToFinish: (tooSlowNow || stillTooSlow) && !stalled,
  };
}

// Call with each view that is put on screen. An upload called too slow stays
// so while its estimate hovers around the limit, which would otherwise make
// the warning flicker, and is let off only once it is clearly back in time;
// and the first share shown is the first one announced.
export function rememberUploadView(
  run: UploadRun,
  view: UploadProgressView
): void {
  run.firstShownPercent ??= view.percent;
  if (!view.stalled) run.judgedTooSlow = view.tooSlowToFinish;
}

export function sameUploadView(
  a: UploadProgressView | null,
  b: UploadProgressView | null
): boolean {
  if (a == null || b == null) return a === b;
  return (
    a.percent === b.percent &&
    a.announcedPercent === b.announcedPercent &&
    a.sentBytes === b.sentBytes &&
    a.totalBytes === b.totalBytes &&
    a.secondsLeft === b.secondsLeft &&
    a.stalled === b.stalled &&
    a.tooSlowToFinish === b.tooSlowToFinish
  );
}
