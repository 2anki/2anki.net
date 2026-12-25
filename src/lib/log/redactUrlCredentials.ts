// Sign-in, password reset, claim, email-change and unsubscribe links carry
// their one-time token in the address, and so do OAuth callbacks. The access
// log and stored error events write every address (request line and
// referrer), so without this a log reader holds working tokens (CWE-532).
// A link nested in a return address arrives percent-encoded once, twice or
// more, so every separator also matches its escape at any depth (%2F, %252F,
// …). Nothing is decoded, so a malformed escape cannot let a token through.
const anyDepthEscape = (hex: string): string => `%(?:25)*${hex}`;
const SLASH = `(?:/|${anyDepthEscape('2F')})`;
const EQUALS = `(?:=|${anyDepthEscape('3D')})`;
const COLON = `(?::|${anyDepthEscape('3A')})`;
const QUERY_START = `(?:[?&]|${anyDepthEscape('(?:3F|26)')})`;
const SEGMENT_CHAR = `(?!${anyDepthEscape('(?:2F|3F|23|26)')})[^/?#&\\s"]`;
const QUERY_VALUE_CHAR = `(?!${anyDepthEscape('26')})[^&#\\s"]`;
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
const TOKEN_IN_QUERY = new RegExp(
  `(${QUERY_START}(?:token|t|uid|code)${EQUALS})(?:${QUERY_VALUE_CHAR})+`,
  'gi'
);

export function redactUrlCredentials(text: string): string {
  return text
    .replace(TOKEN_IN_PATH, '$1<redacted>')
    .replace(BEARER_TOKEN_IN_PATH, '$1<redacted>')
    .replace(TOKEN_IN_QUERY, '$1<redacted>');
}
