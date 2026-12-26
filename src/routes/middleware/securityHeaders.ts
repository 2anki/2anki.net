import { Request, Response, NextFunction } from 'express';
import {
  MCP_AUTHORIZE_PATH,
  MCP_LOGIN_RETURN_COOKIE,
} from '../../lib/mcp/loginReturn';

const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'camera=(self)',
  'display-capture=()',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'serial=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ');

const OPENER_POLICY = 'same-origin-allow-popups';

// A connector can open its sign-in in a popup from its own origin. Any COOP on
// a page in that chain severs window.opener for good, so the popup could not
// hand the result back.
function isConnectorSignIn(req: Request): boolean {
  if (req.path === MCP_AUTHORIZE_PATH) {
    return true;
  }
  const cookies = req.cookies as Record<string, unknown> | undefined;
  return cookies?.[MCP_LOGIN_RETURN_COOKIE] != null;
}

export function securityHeaders(
  req: Request,
  res: Response,
  next: NextFunction
) {
  res.setHeader(
    'Strict-Transport-Security',
    'max-age=31536000; includeSubDomains'
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  if (!isConnectorSignIn(req)) {
    res.setHeader('Cross-Origin-Opener-Policy', OPENER_POLICY);
  }
  next();
}
