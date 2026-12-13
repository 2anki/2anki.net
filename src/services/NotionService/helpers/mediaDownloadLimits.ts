import { RemoteMediaDeadlineError } from './RemoteMediaDeadlineError';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

const MEGABYTE = 1024 * 1024;

export interface MediaDownloadLimits {
  readonly maxBytes: number;
  readonly deadlineMs: number;
  readonly idleTimeoutMs?: number;
}

export const REMOTE_MEDIA_DEADLINE_MS = 15 * 60 * 1000;

export const NOTION_AUDIO_DOWNLOAD_LIMITS: MediaDownloadLimits = {
  maxBytes: 100 * MEGABYTE,
  deadlineMs: REMOTE_MEDIA_DEADLINE_MS,
};

export const NOTION_FILE_DOWNLOAD_LIMITS: MediaDownloadLimits = {
  maxBytes: 100 * MEGABYTE,
  deadlineMs: REMOTE_MEDIA_DEADLINE_MS,
};

export const NOTION_VIDEO_DOWNLOAD_LIMITS: MediaDownloadLimits = {
  maxBytes: 100 * MEGABYTE,
  deadlineMs: REMOTE_MEDIA_DEADLINE_MS,
};

export const isOverMediaDownloadLimit = (
  error: unknown
): error is RemoteMediaTooLargeError | RemoteMediaDeadlineError =>
  error instanceof RemoteMediaTooLargeError ||
  error instanceof RemoteMediaDeadlineError;
