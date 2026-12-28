import {
  COLON,
  EQUALS,
  QUERY_START,
  SEGMENT_CHAR,
  SLASH,
  queryValuePatterns,
  routeWord,
} from './encodedUrlSeparators';

// Sign-in, password reset, claim, email-change and unsubscribe links carry
// their one-time token in the address, and so do OAuth callbacks. The access
// log and stored error events write every address (request line and
// referrer), so without this a log reader holds working tokens (CWE-532).
const TOKEN_SEGMENT = `(?:${SEGMENT_CHAR})+`;

// A path may repeat or percent-encode its slashes (//download/x,
// /download//x, %2Fdownload%2Fx) and still name the same route, so every
// separator inside a prefix matches a run of them. The first slash of a
// prefix is matched once, or after a fixed anchor, so a long run of slashes
// stays linear (CWE-1333).
const SLASHES = `${SLASH}+`;

const API = routeWord('api');
const USERS = routeWord('users');

const TOKEN_IN_PATH = new RegExp(
  `(${SLASH}(?:${API}${SLASHES})?${USERS}${SLASHES}${routeWord('r')}${SLASHES}|${SLASH}${API}${SLASHES}${USERS}${SLASHES}${routeWord('verify')}${SLASHES}|${SLASH}${API}${SLASHES}${USERS}${SLASHES}${routeWord('magic')}${SLASHES}(?!${routeWord('confirm')}(?:[/?#&\\s"%]|$))|${SLASH}${API}${SLASHES}${routeWord('download')}${SLASHES}${routeWord('recover')}${SLASHES})${TOKEN_SEGMENT}`,
  'gi'
);
// Share links (/s/, /api/shares/), Ankify session links (/v/), deck
// download links (/download/<workspace id>) and MCP deck links
// (/api/mcp/decks/<id>/download) are bearer access to a deck.
// The short prefixes count only at the start of a path (line start, after a
// space, quote or query `=`, or right after a host) so a path that merely
// contains an /s/ segment is left alone. The host is matched forward and
// bounded, never in a lookbehind, so a long header stays linear (CWE-1333).
const BEARER_TOKEN_IN_PATH = new RegExp(
  `(${SLASH}${API}${SLASHES}(?:${routeWord('shares')}|${routeWord('mcp')}${SLASHES}${routeWord('decks')})${SLASHES}|(?:^|[\\s"]|${EQUALS}|${COLON}${SLASH}${SLASH}(?:${SEGMENT_CHAR}){1,255})${SLASHES}(?:${routeWord('s')}|${routeWord('v')}|${routeWord('download')})${SLASHES})${TOKEN_SEGMENT}`,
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

const TOKENS_IN_QUERY = queryValuePatterns(
  `(?:${URL_CREDENTIAL_QUERY_KEYS.join('|')})`
);

export function redactUrlCredentials(text: string): string {
  return TOKENS_IN_QUERY.reduce(
    (redacted, pattern) => redacted.replace(pattern, '$1<redacted>'),
    text
      .replace(TOKEN_IN_PATH, '$1<redacted>')
      .replace(BEARER_TOKEN_IN_PATH, '$1<redacted>')
  );
}
