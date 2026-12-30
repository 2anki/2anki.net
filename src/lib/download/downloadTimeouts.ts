export const DOWNLOAD_IDLE_MS = 60_000;
const DEADLINE_BASE_MS = 60_000;
const SLOWEST_BYTES_PER_SECOND = 16 * 1024;

export function storedDownloadDeadlineMs(bytes: number): number {
  return DEADLINE_BASE_MS + (bytes * 1000) / SLOWEST_BYTES_PER_SECOND;
}

export interface DownloadTimeouts {
  idleMs?: number;
  deadlineMs?: (bytes: number) => number;
}
