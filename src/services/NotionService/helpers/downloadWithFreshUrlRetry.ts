import { GetBlockResponse } from '@notionhq/client/build/src/api-endpoints';

import NotionAPIWrapper from '../NotionAPIWrapper';
import { isOverMediaDownloadLimit } from './mediaDownloadLimits';
import { RemoteMediaDeadlineError } from './RemoteMediaDeadlineError';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

export type MediaSourceType = 'file' | 'external';

type MediaDownload = (url: string) => Promise<Buffer | null>;

export type MediaFetchOutcome =
  | { readonly kind: 'downloaded'; readonly contents: Buffer }
  | { readonly kind: 'over_limit' }
  | { readonly kind: 'unavailable' };

interface FreshUrlRetryParams {
  api: NotionAPIWrapper;
  blockId: string;
  url: string;
  sourceType: MediaSourceType;
  extractFreshUrl: (block: GetBlockResponse) => string | null;
  download: MediaDownload;
}

const UNAVAILABLE: MediaFetchOutcome = { kind: 'unavailable' };

async function resolveFreshUrl(
  api: NotionAPIWrapper,
  blockId: string,
  extractFreshUrl: (block: GetBlockResponse) => string | null
): Promise<string | null> {
  try {
    const freshBlock = await api.getBlock(blockId);
    return extractFreshUrl(freshBlock);
  } catch (error) {
    console.warn(
      `Could not re-fetch Notion block ${blockId} for a fresh media URL`,
      error
    );
    return null;
  }
}

function warnSkipped(blockId: string, reason: string): void {
  console.warn(`Skipping media fetch for Notion block ${blockId} — ${reason}`);
}

function overLimitReason(
  error: RemoteMediaTooLargeError | RemoteMediaDeadlineError
): string {
  if (error instanceof RemoteMediaTooLargeError) {
    return `the file is over its ${error.limitBytes} byte download limit`;
  }
  return `the download took longer than its ${error.limitMs / 1000} s limit`;
}

export async function downloadWithFreshUrlRetry(
  params: FreshUrlRetryParams
): Promise<MediaFetchOutcome> {
  try {
    return await downloadRetryingExpiredUrl(params);
  } catch (error) {
    if (isOverMediaDownloadLimit(error)) {
      warnSkipped(params.blockId, overLimitReason(error));
      return { kind: 'over_limit' };
    }
    throw error;
  }
}

async function downloadRetryingExpiredUrl({
  api,
  blockId,
  url,
  sourceType,
  extractFreshUrl,
  download,
}: FreshUrlRetryParams): Promise<MediaFetchOutcome> {
  const contents = await download(url);
  if (contents != null) {
    return { kind: 'downloaded', contents };
  }

  if (sourceType !== 'file') {
    warnSkipped(blockId, 'external media URL returned no content');
    return UNAVAILABLE;
  }

  const freshUrl = await resolveFreshUrl(api, blockId, extractFreshUrl);
  if (freshUrl == null) {
    warnSkipped(blockId, 'signed URL expired and could not be refreshed');
    return UNAVAILABLE;
  }

  const refreshed = await download(freshUrl);
  if (refreshed == null) {
    warnSkipped(blockId, 'signed URL expired and could not be refreshed');
    return UNAVAILABLE;
  }

  console.info(
    `Recovered Notion media for block ${blockId} after refreshing its expired signed URL`
  );
  return { kind: 'downloaded', contents: refreshed };
}
