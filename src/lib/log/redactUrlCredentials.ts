// Sign-in, password reset, claim, email-change and unsubscribe links carry
// their one-time token in the address, and so do OAuth callbacks. The access
// log and stored error events write every address (request line and
// referrer), so without this a log reader holds working tokens (CWE-532).
const TOKEN_IN_PATH =
  /(\/(?:api\/)?users\/r\/|\/api\/users\/verify\/|\/api\/users\/magic\/(?!confirm(?:[/?#\s"]|$))|\/api\/download\/recover\/)[^/?#\s"]+/gi;
// Share links (/s/, /api/shares/), Ankify session links (/v/) and deck
// download links (/download/<workspace id>) are bearer access to a deck.
// The short prefixes count only at the start of a path
// (line start, after a space or quote, or right after a host) so a path that
// merely contains an /s/ segment is left alone. The host is matched forward
// and bounded, never in a lookbehind, so a long header stays linear (CWE-1333).
const BEARER_TOKEN_IN_PATH =
  /(\/api\/shares\/|(?:^|[\s"]|:\/\/[^/?#\s"]{1,255})\/(?:[sv]|download)\/)[^/?#\s"]+/gi;
const TOKEN_IN_QUERY =
  /((?:[?&]|%3F|%26)(?:token|t|uid|code)(?:=|%3D))(?:(?!%26)[^&#\s"])+/gi;
const QUERY_VALUE = /=([^&#\s"]+)/g;
const MAX_DECODE_ROUNDS = 2;
const REDACTED = '<redacted>';

function redactPlainCredentials(text: string): string {
  return text
    .replace(TOKEN_IN_PATH, '$1<redacted>')
    .replace(BEARER_TOKEN_IN_PATH, '$1<redacted>')
    .replace(TOKEN_IN_QUERY, '$1<redacted>');
}

function decodeOnce(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function encodeTimes(text: string, rounds: number): string {
  let encoded = text;
  for (let round = 0; round < rounds; round++) {
    encoded = encodeURIComponent(encoded);
  }
  return encoded;
}

function redactEncodedValue(value: string): string {
  if (!value.includes('%')) return value;
  let decoded = value;
  for (let round = 1; round <= MAX_DECODE_ROUNDS; round++) {
    const next = decodeOnce(decoded);
    if (next == null || next === decoded) return value;
    decoded = next;
    const redacted = redactPlainCredentials(decoded);
    if (redacted !== decoded) {
      return redacted
        .split(REDACTED)
        .map((part) => encodeTimes(part, round))
        .join(REDACTED);
    }
  }
  return value;
}

export function redactUrlCredentials(text: string): string {
  return redactPlainCredentials(text).replace(
    QUERY_VALUE,
    (_match, value: string) => `=${redactEncodedValue(value)}`
  );
}
