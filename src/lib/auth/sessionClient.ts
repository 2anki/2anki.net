import type { IncomingHttpHeaders } from 'node:http';

export type SessionClient = 'app' | 'web';

export interface SessionMark {
  client: SessionClient | null;
  issuedAt: Date | null;
}

const APP_WEB_VIEW_AGENT_PREFIX = '2anki-iOS-App/';

function userAgentOf(headers: IncomingHttpHeaders | undefined): string {
  return headers?.['user-agent'] ?? '';
}

function carriesBrowserFetchMetadata(headers: IncomingHttpHeaders): boolean {
  return headers['sec-fetch-site'] != null || headers['sec-fetch-mode'] != null;
}

// The 2anki iOS and Mac app calls the API through URLSession, which names
// CFNetwork and Darwin in its user agent and sends no fetch metadata. Every
// current browser sends Sec-Fetch-* on fetch and navigation requests.
export function isAppShapedRequest(headers: IncomingHttpHeaders): boolean {
  const agent = userAgentOf(headers);
  return (
    agent.includes('CFNetwork/') &&
    agent.includes('Darwin/') &&
    !carriesBrowserFetchMetadata(headers)
  );
}

export function sessionClientOfSignIn(
  headers: IncomingHttpHeaders | undefined
): SessionClient {
  if (userAgentOf(headers).startsWith(APP_WEB_VIEW_AGENT_PREFIX)) {
    return 'app';
  }
  return headers != null && isAppShapedRequest(headers) ? 'app' : 'web';
}

export function isSessionClient(value: unknown): value is SessionClient {
  return value === 'app' || value === 'web';
}
