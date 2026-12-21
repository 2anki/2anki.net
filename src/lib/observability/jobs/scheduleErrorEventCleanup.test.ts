import { vi } from 'vitest';
import {
  ERROR_EVENT_CLEANUP_INTERVAL_MS,
  ERROR_EVENT_RETENTION_DAYS,
  scheduleErrorEventCleanup,
} from './scheduleErrorEventCleanup';

describe('scheduleErrorEventCleanup', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeRepo(impl?: () => Promise<number>) {
    return {
      deleteOlderThan: vi
        .fn<(days: number) => Promise<number>>()
        .mockImplementation(impl ?? (() => Promise.resolve(0))),
    };
  }

  it('keeps error reports for 30 days and sweeps once a day', () => {
    expect(ERROR_EVENT_RETENTION_DAYS).toBe(30);
    expect(ERROR_EVENT_CLEANUP_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('deletes events older than the retention window after one interval', async () => {
    const repo = makeRepo();
    const handle = scheduleErrorEventCleanup(repo, { intervalMs: 1000 });

    vi.advanceTimersByTime(1000);
    await Promise.resolve();

    expect(repo.deleteOlderThan).toHaveBeenCalledTimes(1);
    expect(repo.deleteOlderThan).toHaveBeenCalledWith(
      ERROR_EVENT_RETENTION_DAYS
    );
    clearInterval(handle);
  });

  it('does not fire before the interval elapses', () => {
    const repo = makeRepo();
    const handle = scheduleErrorEventCleanup(repo, { intervalMs: 1000 });

    vi.advanceTimersByTime(999);

    expect(repo.deleteOlderThan).not.toHaveBeenCalled();
    clearInterval(handle);
  });

  it('logs only the count of deleted reports', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const repo = makeRepo(() => Promise.resolve(7));
    const handle = scheduleErrorEventCleanup(repo, { intervalMs: 1000 });

    vi.advanceTimersByTime(1000);
    await vi.advanceTimersByTimeAsync(0);

    expect(info).toHaveBeenCalledWith(
      `[error-event-cleanup] completed — deleted 7 error report(s) older than ${ERROR_EVENT_RETENTION_DAYS} days`
    );
    clearInterval(handle);
  });

  it('logs a failure and keeps the timer running when the delete throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = makeRepo();
    repo.deleteOlderThan.mockRejectedValueOnce(new Error('db down'));
    const handle = scheduleErrorEventCleanup(repo, { intervalMs: 1000 });

    await vi.advanceTimersByTimeAsync(1000);
    expect(error).toHaveBeenCalledWith(
      '[error-event-cleanup] failed:',
      expect.any(Error)
    );

    await vi.advanceTimersByTimeAsync(1000);
    expect(repo.deleteOlderThan).toHaveBeenCalledTimes(2);
    clearInterval(handle);
  });

  it('does not keep the process alive', () => {
    const handle = scheduleErrorEventCleanup(makeRepo(), { intervalMs: 1000 });
    expect(handle.hasRef()).toBe(false);
    clearInterval(handle);
  });
});
