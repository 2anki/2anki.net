export const HEARD_ABOUT_SOURCES = [
  'friend_or_classmate',
  'teacher_or_course',
  'youtube_or_tiktok',
  'search',
  'ai_assistant',
  'other',
] as const;

export type HeardAboutSource = (typeof HEARD_ABOUT_SOURCES)[number];

const SOURCE_SET: ReadonlySet<string> = new Set(HEARD_ABOUT_SOURCES);

export function isHeardAboutSource(value: unknown): value is HeardAboutSource {
  return typeof value === 'string' && SOURCE_SET.has(value);
}

export const HEARD_ABOUT_DETAIL_MAX = 200;
