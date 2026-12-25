import { isRecord } from '../../misc/isRecord';

function parseJsonColumn(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

export function unwrapStoredSettingsPayload(
  stored: unknown
): Record<string, string> {
  const parsed = parseJsonColumn(stored);
  if (!isRecord(parsed)) {
    return {};
  }
  if (isRecord(parsed.payload)) {
    return parsed.payload as Record<string, string>;
  }
  return parsed as Record<string, string>;
}
