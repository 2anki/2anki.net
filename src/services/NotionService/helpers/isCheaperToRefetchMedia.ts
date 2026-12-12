import type { ListBlockChildrenResponse } from '@notionhq/client/build/src/api-endpoints';

const NOTION_BLOCK_WINDOW = 100;
const DOWNLOADED_MEDIA_TYPES = new Set(['image', 'audio', 'video', 'file']);

type BlockResult = ListBlockChildrenResponse['results'][number];

interface HostedMedia {
  type?: string;
  file?: { expiry_time?: string };
}

function holdsExpiredMediaUrl(block: BlockResult, now: number): boolean {
  if (!('type' in block) || !DOWNLOADED_MEDIA_TYPES.has(block.type)) {
    return false;
  }
  const media = (block as unknown as Record<string, HostedMedia | undefined>)[
    block.type
  ];
  if (media?.type !== 'file' || media.file?.expiry_time == null) {
    return false;
  }
  return Date.parse(media.file.expiry_time) <= now;
}

// Notion signs its own media URLs for about an hour. Each expired one in a
// cached list costs a refused download and a block fetch of its own, while one
// list call per window of blocks brings back a fresh URL for all of them.
export function isCheaperToRefetchMedia(
  payload: ListBlockChildrenResponse,
  now: number
): boolean {
  const listCalls = Math.ceil(payload.results.length / NOTION_BLOCK_WINDOW);
  const expired = payload.results.filter((block) =>
    holdsExpiredMediaUrl(block, now)
  ).length;
  return expired > 0 && expired >= listCalls;
}
