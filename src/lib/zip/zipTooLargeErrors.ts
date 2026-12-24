function formatGigabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// The names are what survive the upload worker's thread boundary (errors
// cross it as { message, name }), so zipErrorCode, jobFailureReason and
// isExpectedUploadState match on them, not the classes.
export class ZipTooManyEntriesError extends Error {
  constructor(maxEntries: number) {
    super(
      `This upload is too large to process — it holds over ${maxEntries.toLocaleString(
        'en-US'
      )} files. Split it into smaller uploads and try again.`
    );
    this.name = 'ZipTooManyEntriesError';
  }
}

export class ZipDecompressedTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(
      `This upload is too large to process — it decompresses to over ${formatGigabytes(
        maxBytes
      )}. Split it into smaller uploads and try again.`
    );
    this.name = 'ZipDecompressedTooLargeError';
  }
}

export class ZipTextTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(
      `This upload is too large to process — it holds over ${formatGigabytes(
        maxBytes
      )} of text in memory. Split it into smaller uploads and try again.`
    );
    this.name = 'ZipTextTooLargeError';
  }
}

export const ZIP_TOO_LARGE_ERROR_NAMES = [
  'ZipTooManyEntriesError',
  'ZipDecompressedTooLargeError',
  'ZipTextTooLargeError',
] as const;
