import pLimit from 'p-limit';

import { downloadMediaOrSkip } from './downloadMediaOrSkip';

export const MAX_REMOTE_IMAGE_BYTES = 50 * 1024 * 1024;

export const MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT = 5;

const inFlight = pLimit(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT);

export function downloadRemoteImage(
  url: string,
  idleTimeoutMs?: number
): Promise<Buffer | null> {
  return inFlight(() =>
    downloadMediaOrSkip(url, MAX_REMOTE_IMAGE_BYTES, idleTimeoutMs)
  );
}
