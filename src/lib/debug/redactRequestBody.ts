import { redactLogText } from '../log/redactLogText';
import { NOTION_CONNECT_QUERY_KEYS } from '../log/redactNotionConnectSecrets';
import { URL_CREDENTIAL_QUERY_KEYS } from '../log/redactUrlCredentials';

// A match by name, not a fixed list, so a new secret field is hidden by default.
// Hiding a harmless field from a debug copy costs nothing.
const SECRET_FIELD =
  /credential|pass|token|secret|auth|key|session|cookie|csrf|xsrf|jwt|jws/i;

const SECRET_FIELD_WORD_ENDING = /(?:sid|pwd)s?\d*$/i;

const CAMEL_CASE_WORD_BOUNDARY = /[._\-[\]\s:]|(?<=[a-z\d])(?=[A-Z])/;

const ACRONYM_AND_DIGIT_WORD_BOUNDARY =
  /[._\-[\]\s:]|(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z](?!s(?![a-z]))[a-z])|(?<=\d)(?=[a-z])/;

const FIELD_WORD_BOUNDARIES = [
  CAMEL_CASE_WORD_BOUNDARY,
  ACRONYM_AND_DIGIT_WORD_BOUNDARY,
];

function hasSecretWord(key: string): boolean {
  return (
    SECRET_FIELD.test(key) ||
    FIELD_WORD_BOUNDARIES.some((boundary) =>
      key.split(boundary).some((word) => SECRET_FIELD_WORD_ENDING.test(word))
    )
  );
}

// Each spelling and each way of splitting words can hide a key the other shows,
// so a key is hidden when any of them finds a secret word.
function isSecretField(rawKey: string): boolean {
  return hasSecretWord(rawKey) || hasSecretWord(rawKey.normalize('NFKC'));
}

// The keys the access log already hides in a URL, so a query value that log
// would not write does not reach a debug copy either.
const ONE_TIME_QUERY_KEYS = [
  ...URL_CREDENTIAL_QUERY_KEYS,
  ...NOTION_CONNECT_QUERY_KEYS,
];

const NATIVE_CONNECT_BODY_KEYS = [
  'handoff',
  'verifier',
  'code_verifier',
  'claim_uid',
];

const ONE_TIME_KEYS = new Set(
  [...ONE_TIME_QUERY_KEYS, ...NATIVE_CONNECT_BODY_KEYS].map((key) =>
    key.toLowerCase()
  )
);

const REDACTED = '[redacted]';

// Debug copies of a request go to an inbox and to disk, and a request can carry
// a PDF password, an account password or a Google Drive access token.
export function redactRequestBody(body: unknown): unknown {
  if (Array.isArray(body)) {
    return body.map(redactRequestBody);
  }
  if (body == null || typeof body !== 'object') {
    return body;
  }
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => [
      key,
      isSecretField(key) ? REDACTED : redactRequestBody(value),
    ])
  );
}

function withoutOneTimeValues(fields: unknown): unknown {
  if (Array.isArray(fields)) {
    return fields.map(withoutOneTimeValues);
  }
  if (fields == null || typeof fields !== 'object') {
    return fields;
  }
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      ONE_TIME_KEYS.has(key.toLowerCase())
        ? REDACTED
        : withoutOneTimeValues(value),
    ])
  );
}

function redactedJson(fields: unknown, indent = 0): string {
  const json: string | undefined = JSON.stringify(
    redactRequestBody(withoutOneTimeValues(fields)),
    null,
    indent
  );
  return json == null ? String(json) : redactLogText(json);
}

export function redactEmailRequestBody(body: unknown): string {
  return redactedJson(body);
}

export function redactSavedRequestBody(body: unknown): string {
  return redactedJson(body, 2);
}

// A query also carries sign-in codes, OAuth state and return addresses that
// hold a token, none of which a secret-sounding key name gives away.
export function redactRequestQuery(query: unknown): string {
  return redactedJson(query);
}
