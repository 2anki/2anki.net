import { COLON, queryValuePatterns } from './encodedUrlSeparators';

// A connect started in the iOS or Mac app puts its challenge on the
// get-notion-link URL, and Notion returns the one-time state on the callback
// URL. Both URLs reach the access log and stored error events, and neither
// value belongs there (CWE-532).
const CHALLENGE_KEY = 'challenge';
const STATE_KEY = 'state';

export const NOTION_CONNECT_QUERY_KEYS = [CHALLENGE_KEY, STATE_KEY];

const NOTION_CONNECT_SECRETS = [
  ...queryValuePatterns(CHALLENGE_KEY),
  ...queryValuePatterns(STATE_KEY, `native${COLON}`),
];

export function redactNotionConnectSecrets(text: string): string {
  return NOTION_CONNECT_SECRETS.reduce(
    (redacted, pattern) => redacted.replace(pattern, '$1<redacted>'),
    text
  );
}
