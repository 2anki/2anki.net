import { SEGMENT_CHAR, SLASH } from './encodedUrlSeparators';

// A deck made through the connector downloads from /api/mcp/decks/:id with no
// sign-in, so the id is the credential for that deck. It must not reach the
// access log or stored error events (CWE-532).
const CONNECTOR_DECK_ID = new RegExp(
  `(${SLASH}api${SLASH}mcp${SLASH}decks${SLASH})(?:${SEGMENT_CHAR})+`,
  'gi'
);

export function redactConnectorDeckIds(text: string): string {
  return text.replace(CONNECTOR_DECK_ID, '$1<redacted>');
}
