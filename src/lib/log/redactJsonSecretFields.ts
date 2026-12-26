import { COLON, QUOTE, quotedValueChar } from './encodedUrlSeparators';

// An upstream error message, a logged request body or a state value in an
// address can carry JSON, and that JSON can itself sit inside a JSON string or
// a percent-encoded query. A password, token or secret field in it must not
// reach pm2 logs or stored error events at any of those depths (CWE-532).
const MAX_KEY_AFFIX_LENGTH = 40;
const MAX_SPACING = 8;
const KEY_AFFIX = `[\\w-]{0,${MAX_KEY_AFFIX_LENGTH}}`;
const SECRET_KEY = `${KEY_AFFIX}(?:password|secret|token)${KEY_AFFIX}`;
const SPACING = `(?:\\s|\\+|%(?:25)*20){0,${MAX_SPACING}}`;
const ALREADY_MASKED = String.raw`(?:\[redacted\]|<redacted>)`;
const VALUE_QUOTE = 'valueQuote';

const SECRET_FIELD = new RegExp(
  `(${QUOTE}${SECRET_KEY}${QUOTE}${SPACING}${COLON}${SPACING}(?<${VALUE_QUOTE}>${QUOTE}))(?!${ALREADY_MASKED})(?:${quotedValueChar(VALUE_QUOTE)})+`,
  'gi'
);

export function redactJsonSecretFields(text: string): string {
  return text.replace(SECRET_FIELD, '$1<redacted>');
}
