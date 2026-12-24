import { walkZipDirectory } from '../../../lib/zip/walkZipDirectory';

// An early refusal read off the zip directory before mammoth inflates
// anything. The bound is the parent's RSS watch on the conversion child; a
// crafted directory can understate its sizes, so this only turns away files
// that admit they are too big. Pictures are left out of the total because a
// chat conversion never reads them.
export const MAX_DOCX_ENTRIES = 10_000;
export const MAX_DOCX_DECLARED_INFLATED_BYTES = 64 * 1024 * 1024;

const MEDIA_PREFIX = 'word/media/';

export function refuseOversizedDocx(contents: Buffer): void {
  let entries = 0;
  let declaredBytes = 0;
  let overCeiling = false;
  const walk = walkZipDirectory(contents, (entry) => {
    entries += 1;
    if (!entry.name.startsWith(MEDIA_PREFIX)) {
      declaredBytes += Math.max(entry.originalSize, entry.compressedSize);
    }
    overCeiling =
      entries > MAX_DOCX_ENTRIES ||
      declaredBytes > MAX_DOCX_DECLARED_INFLATED_BYTES;
    return overCeiling ? 'stop' : 'continue';
  });
  if (overCeiling) {
    throw new Error(
      `docx_too_large: over ${MAX_DOCX_ENTRIES} entries or ${MAX_DOCX_DECLARED_INFLATED_BYTES} declared bytes`
    );
  }
  if (walk === 'unreadable') {
    throw new Error('docx_parse_failed: the zip directory is unreadable');
  }
}
