import { redactLogText } from '../log/redactLogText';
import { NOTION_CONNECT_QUERY_KEYS } from '../log/redactNotionConnectSecrets';
import { URL_CREDENTIAL_QUERY_KEYS } from '../log/redactUrlCredentials';

// A match by name, not a fixed list, so a new secret field is hidden by default.
// Hiding a harmless field from a debug copy costs nothing.
const SECRET_FIELD = /credential|pass|token|secret|auth|key|session/i;

// The keys the access log already hides in a URL, so a query value that log
// would not write does not reach a debug copy either.
const ONE_TIME_QUERY_KEYS = new Set(
  [...URL_CREDENTIAL_QUERY_KEYS, ...NOTION_CONNECT_QUERY_KEYS].map((key) =>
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
      SECRET_FIELD.test(key) ? REDACTED : redactRequestBody(value),
    ])
  );
}

function withoutOneTimeQueryValues(query: unknown): unknown {
  if (query == null || typeof query !== 'object' || Array.isArray(query)) {
    return query;
  }
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      ONE_TIME_QUERY_KEYS.has(key.toLowerCase()) ? REDACTED : value,
    ])
  );
}

// A query also carries sign-in codes, OAuth state and return addresses that
// hold a token, none of which a secret-sounding key name gives away.
export function redactRequestQuery(query: unknown): string {
  const json: string | undefined = JSON.stringify(
    redactRequestBody(withoutOneTimeQueryValues(query))
  );
  return json == null ? String(json) : redactLogText(json);
}
