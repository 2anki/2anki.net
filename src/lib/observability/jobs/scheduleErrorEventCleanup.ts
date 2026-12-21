import type { ErrorEventRepository } from '../../../data_layer/ErrorEventRepository';

export const ERROR_EVENT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

// The privacy policy promises anonymous error reports are deleted after 30
// days.
export const ERROR_EVENT_RETENTION_DAYS = 30;

type CleanupRepository = Pick<ErrorEventRepository, 'deleteOlderThan'>;

export const scheduleErrorEventCleanup = (
  repo: CleanupRepository,
  options: { intervalMs?: number } = {}
): NodeJS.Timeout => {
  const intervalMs = options.intervalMs ?? ERROR_EVENT_CLEANUP_INTERVAL_MS;

  const tick = async () => {
    try {
      const deleted = await repo.deleteOlderThan(ERROR_EVENT_RETENTION_DAYS);
      console.info(
        `[error-event-cleanup] completed — deleted ${deleted} error report(s) older than ${ERROR_EVENT_RETENTION_DAYS} days`
      );
    } catch (error) {
      console.error('[error-event-cleanup] failed:', error);
    }
  };

  const handle = setInterval(tick, intervalMs);
  handle.unref();
  return handle;
};
