export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LARGEST_CLOUD_FILE_BYTES = 10 * 1024 ** 4;

export function isPickedByteCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= LARGEST_CLOUD_FILE_BYTES
  );
}

export function isBoundedText(
  value: unknown,
  maxLength: number
): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= maxLength
  );
}
