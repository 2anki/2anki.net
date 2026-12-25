import {
  COLON,
  EQUALS,
  QUERY_START,
  QUERY_VALUE_CHAR,
} from './encodedUrlSeparators';

// A connect started in the iOS or Mac app puts its challenge on the
// get-notion-link URL, and Notion returns the one-time state on the callback
// URL. Both URLs reach the access log and stored error events, and neither
// value belongs there (CWE-532).
const CHALLENGE_KEY = 'challenge';
const STATE_KEY = 'state';

export const NOTION_CONNECT_QUERY_KEYS = [CHALLENGE_KEY, STATE_KEY];

const CHALLENGE = new RegExp(
  `(${QUERY_START}${CHALLENGE_KEY}${EQUALS})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);
const NATIVE_STATE = new RegExp(
  `(${QUERY_START}${STATE_KEY}${EQUALS}native${COLON})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);

export function redactNotionConnectSecrets(text: string): string {
  return text
    .replace(CHALLENGE, '$1<redacted>')
    .replace(NATIVE_STATE, '$1<redacted>');
}
