// A link nested in a return address arrives percent-encoded once, twice or
// more, so every separator also matches its escape at any depth (%2F, %252F,
// …). Nothing is decoded, so a malformed escape cannot let a secret through.
const anyDepthEscape = (hex: string): string => `%(?:25)*${hex}`;

export const SLASH = `(?:/|${anyDepthEscape('2F')})`;
export const EQUALS = `(?:=|${anyDepthEscape('3D')})`;
export const COLON = `(?::|${anyDepthEscape('3A')})`;
export const QUERY_START = `(?:[?&]|${anyDepthEscape('(?:3F|26)')})`;
export const SEGMENT_CHAR = `(?!${anyDepthEscape('(?:2F|3F|23|26)')})[^/?#&\\s"]`;

// A path may percent-encode its letters too (/%64ownload/x, /%44OWNLOAD/x)
// and still name the same route, so each letter of a route word also matches
// its escape, in either case, at any depth. Matching the escapes instead of
// decoding them means no decoded text is ever matched again (CWE-174).
const hexOf = (char: string): string =>
  char.charCodeAt(0).toString(16).toUpperCase();

export const routeWord = (word: string): string =>
  [...word]
    .map((letter) => {
      const lower = letter.toLowerCase();
      const upper = letter.toUpperCase();
      return `(?:${lower}|${anyDepthEscape(`(?:${hexOf(lower)}|${hexOf(upper)})`)})`;
    })
    .join('');

// A query value ends only at an & encoded no deeper than the = that opened it.
// After a raw = every encoded & is part of the value; after %253D a %252526
// is too. Masking a little more is safe, leaving a tail of a secret is not.
const QUERY_VALUE_CHAR_AFTER_RAW_EQUALS = '[^&#\\s"]';
const EQUALS_DEPTH = 'equalsDepth';
const QUERY_VALUE_CHAR_AFTER_ENCODED_EQUALS = `(?:%\\k<${EQUALS_DEPTH}>(?:25)+26|(?!${anyDepthEscape('26')})[^&#\\s"])`;

export const queryValuePatterns = (
  keyPattern: string,
  afterEquals = ''
): RegExp[] => [
  new RegExp(
    `(${QUERY_START}${keyPattern}=${afterEquals})${QUERY_VALUE_CHAR_AFTER_RAW_EQUALS}+`,
    'gi'
  ),
  new RegExp(
    `(${QUERY_START}${keyPattern}%(?<${EQUALS_DEPTH}>(?:25)*)3D${afterEquals})${QUERY_VALUE_CHAR_AFTER_ENCODED_EQUALS}+`,
    'gi'
  ),
];

// JSON written into a JSON string escapes its quotes once per level (\", \\\",
// …), and a query can percent-encode the backslashes as well as the quote
// (%5C%22). The run is capped so a long run of backslashes stays linear
// (CWE-1333).
const MAX_QUOTE_ESCAPES = 31;
const BACKSLASH = `(?:\\\\|${anyDepthEscape('5C')})`;
export const QUOTE = `(?:${BACKSLASH}{0,${MAX_QUOTE_ESCAPES}}(?:"|${anyDepthEscape('22')}))`;

// A quoted value ends only at a quote escaped exactly like the one that opened
// it. A quote escaped one level deeper is part of the value, and a value with
// no such quote runs to the end of its line, so no tail of a secret is left.
export const quotedValueChar = (openingQuoteGroup: string): string =>
  `(?:(?!\\k<${openingQuoteGroup}>)[^\\r\\n]|(?<=${BACKSLASH})\\k<${openingQuoteGroup}>)`;
