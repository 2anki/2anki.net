import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { securityHeaders } from './securityHeaders';
import versionRouter from '../VersionRouter';
import { mountWebBuild } from '../../lib/mountWebBuild';
import {
  MCP_AUTHORIZE_PATH,
  MCP_LOGIN_RETURN_COOKIE,
} from '../../lib/mcp/loginReturn';

interface AddressWithPort {
  port: number;
}

const PERMISSIONS_POLICY =
  'accelerometer=(), camera=(self), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=(), xr-spatial-tracking=()';

const serverSource = fs.readFileSync(
  path.join(__dirname, '../../server.ts'),
  'utf8'
);

let buildDir: string;

beforeAll(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-headers-'));
  fs.writeFileSync(path.join(buildDir, 'page.html'), '<html>page</html>');
});

afterAll(() => {
  fs.rmSync(buildDir, { recursive: true, force: true });
});

function appWithRealRoutes(): express.Express {
  const app = express();
  app.use(cookieParser());
  app.use(securityHeaders);
  mountWebBuild(app, buildDir);
  app.use(versionRouter());
  app.get(MCP_AUTHORIZE_PATH, (_req, res) => res.send('<html>consent</html>'));
  app.get('/login', (_req, res) => res.send('<html>spa</html>'));
  return app;
}

async function headersFor(
  app: express.Express,
  url: string,
  cookie?: string
): Promise<{ status: number; headers: Headers }> {
  const server = http.createServer(app).listen(0);
  try {
    const port = (server.address() as AddressWithPort).port;
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      headers: cookie == null ? {} : { cookie },
    });
    return { status: res.status, headers: res.headers };
  } finally {
    server.close();
  }
}

describe('securityHeaders wire-up', () => {
  it.each([
    'mountWebBuild(app',
    'app.use(versionRouter())',
    'app.use(mcpRouter())',
    'app.use(defaultRouter())',
  ])('is mounted in server.ts before %s', (later) => {
    const mount = serverSource.indexOf('app.use(securityHeaders)');
    const cookies = serverSource.indexOf('app.use(cookieParser())');
    const responder = serverSource.indexOf(later);
    expect(responder).toBeGreaterThan(-1);
    expect(cookies).toBeGreaterThan(-1);
    expect(cookies).toBeLessThan(mount);
    expect(mount).toBeLessThan(responder);
  });

  it.each([
    ['an HTML page from the web build', '/page.html'],
    ['an API route', '/api/version'],
  ])('sends Permissions-Policy and COOP on %s', async (_label, url) => {
    const { status, headers } = await headersFor(appWithRealRoutes(), url);
    expect(status).toBe(200);
    expect(headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
    expect(headers.get('cross-origin-opener-policy')).toBe(
      'same-origin-allow-popups'
    );
  });

  it('keeps clipboard, fullscreen, autoplay and screen wake lock out of the deny list', async () => {
    const { headers } = await headersFor(appWithRealRoutes(), '/page.html');
    const policy = headers.get('permissions-policy') ?? '';
    expect(policy).not.toMatch(
      /clipboard|fullscreen|autoplay|screen-wake-lock|publickey|identity-credentials/
    );
  });

  it('leaves COOP off the MCP authorize page so a connector popup keeps its opener', async () => {
    const { headers } = await headersFor(
      appWithRealRoutes(),
      `${MCP_AUTHORIZE_PATH}?client_id=abc`
    );
    expect(headers.get('cross-origin-opener-policy')).toBeNull();
    expect(headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
  });

  it('leaves COOP off sign-in pages while a connector authorize return is pending', async () => {
    const { headers } = await headersFor(
      appWithRealRoutes(),
      '/login',
      `${MCP_LOGIN_RETURN_COOKIE}=${encodeURIComponent(`${MCP_AUTHORIZE_PATH}?client_id=abc`)}`
    );
    expect(headers.get('cross-origin-opener-policy')).toBeNull();
  });

  it('sends COOP on the sign-in page when no connector return is pending', async () => {
    const { headers } = await headersFor(appWithRealRoutes(), '/login');
    expect(headers.get('cross-origin-opener-policy')).toBe(
      'same-origin-allow-popups'
    );
  });
});
