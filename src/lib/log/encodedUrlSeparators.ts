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
// …). The run is capped so a long run of backslashes stays linear (CWE-1333).
const MAX_ESCAPE_BACKSLASHES = 31;
const ESCAPED_QUOTE = `\\\\{0,${MAX_ESCAPE_BACKSLASHES}}"`;
export const QUOTE = `(?:${ESCAPED_QUOTE}|${anyDepthEscape('22')})`;
export const QUOTED_VALUE_CHAR = `(?:\\\\(?!${ESCAPED_QUOTE})|(?!${anyDepthEscape('22')})[^"\\\\\\r\\n])`;
