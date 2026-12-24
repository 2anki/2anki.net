import crypto from 'node:crypto';
import path from 'node:path';

export const MAX_FILE_NAME_BYTES = 200;
const MAX_KEPT_EXTENSION_BYTES = 16;
const NAME_HASH_HEX_LENGTH = 8;

// Linux allows 255 bytes per file name, so a 100-character Japanese upload
// (300 bytes) failed with ENAMETOOLONG when written to disk. A long name keeps
// its extension, which the converters dispatch on, and gains a short hash of
// the full name so two long names sharing their first bytes stay apart.
export function capFileNameBytes(name: string): string {
  if (Buffer.byteLength(name, 'utf8') <= MAX_FILE_NAME_BYTES) {
    return name;
  }
  const extension = path.extname(name);
  const keptExtension =
    Buffer.byteLength(extension, 'utf8') <= MAX_KEPT_EXTENSION_BYTES
      ? extension
      : '';
  const stem = name.slice(0, name.length - keptExtension.length);
  const hash = crypto
    .createHash('sha256')
    .update(name)
    .digest('hex')
    .slice(0, NAME_HASH_HEX_LENGTH);
  const suffix = `-${hash}${keptExtension}`;
  const kept = truncateToBytes(
    stem,
    MAX_FILE_NAME_BYTES - Buffer.byteLength(suffix, 'utf8')
  );
  return `${kept}${suffix}`;
}

export function getSafeFilename(name: string) {
  return name.replace(/[/\\\0]/g, '-');
}

export function truncateToBytes(name: string, maxBytes: number): string {
  const encoded = Buffer.from(name, 'utf8');
  if (encoded.length <= maxBytes) {
    return name;
  }
  let end = maxBytes;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return encoded.slice(0, end).toString('utf8');
}

// For a download name built from an uploaded file's name: keeps letters,
// digits and combining marks in any script ("PEDİATRİ", "漢字") plus space,
// dot, underscore and hyphen, and turns everything else (path separators,
// quotes, control characters, punctuation) into "_".
export function toDownloadBasename(name: string): string {
  return name.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '_');
}
