import pLimit from 'p-limit';

import { REQUEST_TIMEOUT_MS } from '../../../lib/httpServerTimeouts';
import { downloadMediaOrSkip } from './downloadMediaOrSkip';
import { REMOTE_MEDIA_DEADLINE_MS } from './mediaDownloadLimits';

export const MAX_REMOTE_IMAGE_BYTES = 50 * 1024 * 1024;

export const MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT = 5;

export const REMOTE_IMAGE_IDLE_TIMEOUT_MS = REQUEST_TIMEOUT_MS;

export type RemoteImageDownloader = (
  url: string,
  idleTimeoutMs: number
) => Promise<Buffer | null>;

export function createRemoteImageDownloader(): RemoteImageDownloader {
  const inFlight = pLimit(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT);
  return (url, idleTimeoutMs) =>
    inFlight(() =>
      downloadMediaOrSkip(url, {
        maxBytes: MAX_REMOTE_IMAGE_BYTES,
        deadlineMs: REMOTE_MEDIA_DEADLINE_MS,
        idleTimeoutMs,
      })
    );
}
