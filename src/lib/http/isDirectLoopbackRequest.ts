import type express from 'express';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Apache adds X-Forwarded-For to every request it proxies, so a request that
 * arrives on loopback without one came from the box itself.
 */
export function isDirectLoopbackRequest(req: express.Request): boolean {
  return (
    req.headers?.['x-forwarded-for'] == null &&
    LOOPBACK_ADDRESSES.has(req.socket?.remoteAddress ?? '')
  );
}
