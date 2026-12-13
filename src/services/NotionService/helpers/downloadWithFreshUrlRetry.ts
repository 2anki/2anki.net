import { GetBlockResponse } from '@notionhq/client/build/src/api-endpoints';

import NotionAPIWrapper from '../NotionAPIWrapper';
import { downloadMediaOrSkip } from './downloadMediaOrSkip';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

export type MediaSourceType = 'file' | 'external';

type MediaDownload = (url: string) => Promise<Buffer | null>;

interface FreshUrlRetryParams {
  api: NotionAPIWrapper;
  blockId: string;
  url: string;
  sourceType: MediaSourceType;
  extractFreshUrl: (block: GetBlockResponse) => string | null;
  download?: MediaDownload;
}

const downloadWithoutLimit: MediaDownload = (url) => downloadMediaOrSkip(url);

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

export async function downloadWithFreshUrlRetry({
  api,
  blockId,
  url,
  sourceType,
  extractFreshUrl,
  download = downloadWithoutLimit,
}: FreshUrlRetryParams): Promise<Buffer | null> {
  try {
    return await downloadRetryingExpiredUrl({
      api,
      blockId,
      url,
      sourceType,
      extractFreshUrl,
      download,
    });
  } catch (error) {
    if (error instanceof RemoteMediaTooLargeError) {
      warnSkipped(
        blockId,
        `the file is over its ${error.limitBytes} byte download limit`
      );
      return null;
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
}: Required<FreshUrlRetryParams>): Promise<Buffer | null> {
  const contents = await download(url);
  if (contents != null) {
    return contents;
  }

  if (sourceType !== 'file') {
    warnSkipped(blockId, 'external media URL returned no content');
    return null;
  }

  const freshUrl = await resolveFreshUrl(api, blockId, extractFreshUrl);
  if (freshUrl == null) {
    warnSkipped(blockId, 'signed URL expired and could not be refreshed');
    return null;
  }

  const refreshed = await download(freshUrl);
  if (refreshed == null) {
    warnSkipped(blockId, 'signed URL expired and could not be refreshed');
    return null;
  }

  console.info(
    `Recovered Notion media for block ${blockId} after refreshing its expired signed URL`
  );
  return refreshed;
}
