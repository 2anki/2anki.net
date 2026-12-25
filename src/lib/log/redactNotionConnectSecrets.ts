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
const CHALLENGE = new RegExp(
  `(${QUERY_START}challenge${EQUALS})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);
const NATIVE_STATE = new RegExp(
  `(${QUERY_START}state${EQUALS}native${COLON})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);

export function redactNotionConnectSecrets(text: string): string {
  return text
    .replace(CHALLENGE, '$1<redacted>')
    .replace(NATIVE_STATE, '$1<redacted>');
}
