function isPick(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePicks(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function getFilesOrEmpty<T>(body: Record<string, string>): T[] {
  if (body === undefined || body === null || !body.files) {
    return [];
  }
  const picks = parsePicks(body.files);
  if (!Array.isArray(picks) || !picks.every(isPick)) {
    return [];
  }
  return picks as T[];
}
