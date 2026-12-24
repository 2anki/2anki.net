import type { Response } from 'express';

export const SANDBOXED_MEDIA_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

export function setSandboxedMediaHeaders(res: Response): void {
  res.setHeader('Content-Security-Policy', SANDBOXED_MEDIA_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
}
