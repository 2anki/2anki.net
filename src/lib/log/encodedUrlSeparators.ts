// A link nested in a return address arrives percent-encoded once, twice or
// more, so every separator also matches its escape at any depth (%2F, %252F,
// …). Nothing is decoded, so a malformed escape cannot let a secret through.
const anyDepthEscape = (hex: string): string => `%(?:25)*${hex}`;

export const SLASH = `(?:/|${anyDepthEscape('2F')})`;
export const EQUALS = `(?:=|${anyDepthEscape('3D')})`;
export const COLON = `(?::|${anyDepthEscape('3A')})`;
export const QUERY_START = `(?:[?&]|${anyDepthEscape('(?:3F|26)')})`;
export const SEGMENT_CHAR = `(?!${anyDepthEscape('(?:2F|3F|23|26)')})[^/?#&\\s"]`;
export const QUERY_VALUE_CHAR = `(?!${anyDepthEscape('26')})[^&#\\s"]`;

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
