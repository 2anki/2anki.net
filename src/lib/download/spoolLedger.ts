import { storedDownloadDeadlineMs } from './downloadTimeouts';

interface OpenDownload {
  owner: string;
  name: string;
  bytes: number;
  expiresAt: number;
}

const ledger = new Map<symbol, OpenDownload>();

function liveDownloads(): OpenDownload[] {
  const now = Date.now();
  for (const [id, download] of ledger) {
    if (download.expiresAt <= now) ledger.delete(id);
  }
  return [...ledger.values()];
}

export function openDownloads(): { names: Set<string>; bytes: number } {
  const live = liveDownloads();
  return {
    names: new Set(live.map((download) => download.name)),
    bytes: live.reduce((sum, download) => sum + download.bytes, 0),
  };
}

export function hasOpenDownload(owner: string): boolean {
  return liveDownloads().some((download) => download.owner === owner);
}

export function openDownload(
  owner: string,
  name: string,
  bytes: number
): (() => void) | null {
  if (hasOpenDownload(owner)) {
    return null;
  }
  const id = Symbol(owner);
  ledger.set(id, {
    owner,
    name,
    bytes,
    expiresAt: Date.now() + 2 * storedDownloadDeadlineMs(bytes),
  });
  return () => {
    ledger.delete(id);
  };
}
