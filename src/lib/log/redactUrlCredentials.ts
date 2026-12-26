import {
  COLON,
  EQUALS,
  QUERY_START,
  QUERY_VALUE_CHAR,
  SEGMENT_CHAR,
  SLASH,
} from './encodedUrlSeparators';

// Sign-in, password reset, claim, email-change and unsubscribe links carry
// their one-time token in the address, and so do OAuth callbacks. The access
// log and stored error events write every address (request line and
// referrer), so without this a log reader holds working tokens (CWE-532).
const TOKEN_SEGMENT = `(?:${SEGMENT_CHAR})+`;

const TOKEN_IN_PATH = new RegExp(
  `(${SLASH}(?:api${SLASH})?users${SLASH}r${SLASH}|${SLASH}api${SLASH}users${SLASH}verify${SLASH}|${SLASH}api${SLASH}users${SLASH}magic${SLASH}(?!confirm(?:[/?#&\\s"%]|$))|${SLASH}api${SLASH}download${SLASH}recover${SLASH})${TOKEN_SEGMENT}`,
  'gi'
);
// Share links (/s/, /api/shares/), Ankify session links (/v/) and deck
// download links (/download/<workspace id>) are bearer access to a deck.
// The short prefixes count only at the start of a path (line start, after a
// space, quote or query `=`, or right after a host) so a path that merely
// contains an /s/ segment is left alone. The host is matched forward and
// bounded, never in a lookbehind, so a long header stays linear (CWE-1333).
const BEARER_TOKEN_IN_PATH = new RegExp(
  `(${SLASH}api${SLASH}shares${SLASH}|(?:^|[\\s"]|${EQUALS}|${COLON}${SLASH}${SLASH}(?:${SEGMENT_CHAR}){1,255})${SLASH}(?:[sv]|download)${SLASH})${TOKEN_SEGMENT}`,
  'gi'
);
export const URL_CREDENTIAL_QUERY_KEYS = [
  'token',
  't',
  'uid',
  'code',
  'password',
  'secret',
];

const TOKEN_IN_QUERY = new RegExp(
  `(${QUERY_START}(?:${URL_CREDENTIAL_QUERY_KEYS.join('|')})${EQUALS})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);

export function redactUrlCredentials(text: string): string {
  return text
    .replace(TOKEN_IN_PATH, '$1<redacted>')
    .replace(BEARER_TOKEN_IN_PATH, '$1<redacted>')
    .replace(TOKEN_IN_QUERY, '$1<redacted>');
}
