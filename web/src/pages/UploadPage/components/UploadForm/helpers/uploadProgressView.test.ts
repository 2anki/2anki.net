import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  addUploadSample,
  rememberUploadView,
  sameUploadView,
  startUploadRun,
  UPLOAD_TIME_LIMIT_SECONDS,
  viewUploadProgress,
  type UploadRun,
} from './uploadProgressView';

const MB = 1024 * 1024;

function runOf(totalBytes: number): UploadRun {
  return startUploadRun(0, totalBytes);
}

function runAtSteadySpeed(
  totalBytes: number,
  bytesPerSecond: number,
  seconds: number
): UploadRun {
  const run = runOf(totalBytes);
  for (let second = 1; second <= seconds; second += 1) {
    addUploadSample(run, {
      atMs: second * 1000,
      sentBytes: second * bytesPerSecond,
    });
  }
  return run;
}

describe('viewUploadProgress', () => {
  it('shows nothing for an upload younger than a second and a half', () => {
    const run = runOf(10 * MB);
    addUploadSample(run, { atMs: 500, sentBytes: MB });

    expect(viewUploadProgress(run, 1400)).toBeNull();
  });

  it('shows nothing until the browser has reported bytes sent', () => {
    expect(viewUploadProgress(runOf(10 * MB), 30_000)).toBeNull();
  });

  it('shows nothing once every byte has been sent', () => {
    const run = runOf(10 * MB);
    addUploadSample(run, { atMs: 4000, sentBytes: 10 * MB });

    expect(viewUploadProgress(run, 5000)).toBeNull();
  });

  it('reports the share sent and the seconds left at the measured speed', () => {
    const run = runAtSteadySpeed(10 * MB, MB / 2, 5);

    expect(viewUploadProgress(run, 5000)).toEqual({
      percent: 25,
      announcedPercent: 25,
      sentBytes: 2.5 * MB,
      totalBytes: 10 * MB,
      secondsLeft: 15,
      stalled: false,
      tooSlowToFinish: false,
    });
  });

  it('holds back the time left until three seconds of sending are measured', () => {
    const run = runOf(10 * MB);
    addUploadSample(run, { atMs: 1000, sentBytes: MB });
    addUploadSample(run, { atMs: 2000, sentBytes: 2 * MB });

    expect(viewUploadProgress(run, 2000)).toMatchObject({
      percent: 20,
      secondsLeft: null,
    });
  });

  it('follows the speed of the last ten seconds, not the whole upload', () => {
    const run = runOf(100 * MB);
    for (let second = 1; second <= 20; second += 1) {
      addUploadSample(run, { atMs: second * 1000, sentBytes: second * MB });
    }
    for (let second = 21; second <= 40; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: 20 * MB + (second - 20) * (MB / 10),
      });
    }

    expect(viewUploadProgress(run, 40_000)?.secondsLeft).toBe(780);
  });

  it('never claims 100 percent while bytes are still unsent', () => {
    const run = runOf(1000);
    addUploadSample(run, { atMs: 2000, sentBytes: 999 });

    expect(viewUploadProgress(run, 2000)?.percent).toBe(99);
  });

  it('calls the upload stalled after ten seconds without a byte, and drops the time left', () => {
    const run = runAtSteadySpeed(10 * MB, MB / 2, 5);

    expect(viewUploadProgress(run, 14_999)).toMatchObject({ stalled: false });
    expect(viewUploadProgress(run, 15_000)).toMatchObject({
      stalled: true,
      secondsLeft: null,
      tooSlowToFinish: false,
    });
  });

  it('ignores a repeated report so it does not reset the stall clock', () => {
    const run = runOf(10 * MB);
    addUploadSample(run, { atMs: 1000, sentBytes: MB });
    addUploadSample(run, { atMs: 9000, sentBytes: MB });

    expect(viewUploadProgress(run, 11_000)).toMatchObject({ stalled: true });
  });

  it('says the upload cannot finish when the time left runs past the server limit', () => {
    const run = runAtSteadySpeed(100 * MB, MB / 20, 20);

    expect(viewUploadProgress(run, 20_000)).toMatchObject({
      secondsLeft: 1980,
      tooSlowToFinish: true,
    });
  });

  it('waits fifteen seconds before judging an upload too slow', () => {
    const run = runAtSteadySpeed(100 * MB, MB / 20, 10);

    expect(viewUploadProgress(run, 10_000)).toMatchObject({
      tooSlowToFinish: false,
    });
  });

  it('counts the time already spent against the server limit', () => {
    const finishesInTime = runAtSteadySpeed(87 * MB, MB / 10, 20);
    const runsOver = runAtSteadySpeed(91 * MB, MB / 10, 20);

    expect(viewUploadProgress(finishesInTime, 20_000)).toMatchObject({
      secondsLeft: 850,
      tooSlowToFinish: false,
    });
    expect(viewUploadProgress(runsOver, 20_000)).toMatchObject({
      secondsLeft: 890,
      tooSlowToFinish: true,
    });
  });
});

describe('what a screen reader is told', () => {
  it('starts with the real share, not a rounded-down zero', () => {
    const run = runOf(100 * MB);
    addUploadSample(run, { atMs: 2000, sentBytes: 20 * MB });

    expect(viewUploadProgress(run, 2000)).toMatchObject({
      percent: 20,
      announcedPercent: 20,
    });
  });

  it('then moves only when a quarter is passed, not with every percent', () => {
    const run = runOf(100 * MB);
    addUploadSample(run, { atMs: 2000, sentBytes: 20 * MB });
    const first = viewUploadProgress(run, 2000);
    rememberUploadView(run, first!);

    addUploadSample(run, { atMs: 3000, sentBytes: 49 * MB });
    expect(viewUploadProgress(run, 3000)).toMatchObject({
      percent: 49,
      announcedPercent: 25,
    });
    addUploadSample(run, { atMs: 3500, sentBytes: 49.5 * MB });
    expect(viewUploadProgress(run, 3500)).toMatchObject({
      percent: 49,
      announcedPercent: 25,
    });
    addUploadSample(run, { atMs: 4000, sentBytes: 56 * MB });
    expect(viewUploadProgress(run, 4000)).toMatchObject({
      percent: 56,
      announcedPercent: 50,
    });
  });
});

describe('an upload once called too slow', () => {
  it('stays too slow while the estimate is only just under the limit', () => {
    const run = runOf(100 * MB);
    for (let second = 1; second <= 20; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: second * (MB / 20),
      });
    }
    const slow = viewUploadProgress(run, 20_000);
    rememberUploadView(run, slow!);

    for (let second = 21; second <= 32; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: MB + (second - 20) * (MB / 8),
      });
    }

    const view = viewUploadProgress(run, 32_000);
    expect(view!.secondsLeft! + 32).toBeLessThan(UPLOAD_TIME_LIMIT_SECONDS);
    expect(view).toMatchObject({ tooSlowToFinish: true });
  });

  it('is let off once the upload is clearly back in time', () => {
    const run = runOf(100 * MB);
    for (let second = 1; second <= 20; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: second * (MB / 20),
      });
    }
    const slow = viewUploadProgress(run, 20_000);
    expect(slow).toMatchObject({ tooSlowToFinish: true });
    rememberUploadView(run, slow!);

    for (let second = 21; second <= 32; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: MB + (second - 20) * MB,
      });
    }

    expect(viewUploadProgress(run, 32_000)).toMatchObject({
      secondsLeft: 87,
      tooSlowToFinish: false,
    });
  });

  it('is not called too slow by a view that was never shown', () => {
    const run = runOf(100 * MB);
    for (let second = 1; second <= 20; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: second * (MB / 20),
      });
    }
    for (let second = 21; second <= 32; second += 1) {
      addUploadSample(run, {
        atMs: second * 1000,
        sentBytes: MB + (second - 20) * MB,
      });
    }

    expect(viewUploadProgress(run, 32_000)).toMatchObject({
      tooSlowToFinish: false,
    });
  });
});

describe('sameUploadView', () => {
  it('tells an unchanged view from one that moved', () => {
    const run = runAtSteadySpeed(10 * MB, MB / 2, 5);
    const view = viewUploadProgress(run, 5000);

    expect(sameUploadView(view, viewUploadProgress(run, 5000))).toBe(true);
    expect(sameUploadView(view, viewUploadProgress(run, 6000))).toBe(false);
    expect(sameUploadView(view, null)).toBe(false);
    expect(sameUploadView(null, null)).toBe(true);
  });
});

describe('the upload time limit', () => {
  it('matches the limit the server ends a request at', () => {
    const serverSource = readFileSync(
      join(__dirname, '../../../../../../../src/lib/httpServerTimeouts.ts'),
      'utf8'
    );
    const limit = /REQUEST_TIMEOUT_MS = ([\d_]+)/.exec(serverSource);

    expect(Number(limit?.[1].replaceAll('_', ''))).toBe(
      UPLOAD_TIME_LIMIT_SECONDS * 1000
    );
  });
});
