import type {
  ZipPhotoReadLimit,
  ZipPhotoReadNotice,
} from './zipPhotoReadAllowance';

const WARNING_PREFIX = 'zip-photo-reads-capped';
const LIMITS = new Map<string, ZipPhotoReadLimit>([
  ['zip', 'zip'],
  ['month', 'month'],
  ['unavailable', 'unavailable'],
]);
const WARNING_RE =
  /^zip-photo-reads-capped:(zip|month|unavailable):(\d+):(\d+):(\d+)$/;

export function zipPhotoReadsCappedWarning(notice: ZipPhotoReadNotice): string {
  return `${WARNING_PREFIX}:${notice.limit}:${notice.read}:${notice.notRead}:${notice.cap}`;
}

export function parseZipPhotoReadsCappedWarning(
  warning: string
): ZipPhotoReadNotice | null {
  const match = WARNING_RE.exec(warning);
  if (match == null) return null;
  return {
    limit: LIMITS.get(match[1]) ?? 'zip',
    read: Number(match[2]),
    notRead: Number(match[3]),
    cap: Number(match[4]),
  };
}

function unreadSentence(notRead: number): string {
  return notRead === 1
    ? '1 image in this zip is in the deck as a plain image, without AI.'
    : `${notRead} images in this zip are in the deck as plain images, without AI.`;
}

function limitSentence(notice: ZipPhotoReadNotice): string {
  if (notice.limit === 'unavailable') {
    const unread = notice.notRead === 1 ? 'it' : 'them';
    return `AI image reads couldn't be checked, so AI left ${unread} unread. Upload the zip again in a few minutes to have AI read ${unread}.`;
  }
  if (notice.limit === 'month') {
    return `AI read ${notice.read} here, and this month's ${notice.cap} AI image reads are used up. They come back on the 1st of next month.`;
  }
  const rest = notice.notRead === 1 ? 'it' : 'them';
  return `AI reads up to ${notice.cap} images per zip and read ${notice.read} here. Look for cards with only an image on the front. Upload ${rest} in another zip to have AI read ${rest}.`;
}

export function zipPhotoReadsCappedWarningText(
  notice: ZipPhotoReadNotice
): string {
  return `${unreadSentence(notice.notRead)} ${limitSentence(notice)}`;
}
