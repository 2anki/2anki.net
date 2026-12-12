import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

import {
  DEFAULT_JSON_BODY_LIMIT_BYTES,
  DOWNLOAD_EDITED_APKG_PATH,
  LARGE_JSON_ROUTES,
  defaultJsonBody,
  routeJsonBody,
  routeJsonBodyForSignedIn,
} from './jsonBodyLimits';
import { sendErrorResponse } from './ErrorHandler';
import {
  MAX_EDITS,
  MAX_TOTAL_FIELD_LENGTH,
} from '../../controllers/helpers/parseCardEdits';

const SIGNED_IN = 'x-test-signed-in';

const jsonOfLength = (length: number): string => {
  const envelope = JSON.stringify({ padding: '' });
  return JSON.stringify({ padding: 'x'.repeat(length - envelope.length) });
};

const concretePath = (pattern: string): string =>
  pattern.replace(/:(\w+)/g, 'sample-$1');

function buildApp(): express.Express {
  const app = express();
  app.use(defaultJsonBody());
  const requireSignIn: express.RequestHandler = (req, res, next) => {
    if (req.headers[SIGNED_IN] === 'yes') {
      next();
      return;
    }
    res.status(401).json({ message: 'Authentication required' });
  };
  const echo: express.RequestHandler = (req, res) => {
    res.json({ parsedLength: JSON.stringify(req.body ?? null).length });
  };
  for (const route of LARGE_JSON_ROUTES) {
    app[route.method](
      route.path,
      requireSignIn,
      routeJsonBody(route.method, route.path),
      echo
    );
  }
  app.post('/api/small', echo);
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => sendErrorResponse(res, err)
  );
  return app;
}

describe('JSON body limits over HTTP', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    server = http.createServer(buildApp());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  const send = async (
    method: string,
    path: string,
    body: string,
    signedIn = true
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: method.toUpperCase(),
      headers: {
        'content-type': 'application/json',
        ...(signedIn ? { [SIGNED_IN]: 'yes' } : {}),
      },
      body,
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };

  const defaultLimit = DEFAULT_JSON_BODY_LIMIT_BYTES;

  it('accepts a body just under the default limit on an ordinary route', async () => {
    const result = await send('post', '/api/small', jsonOfLength(defaultLimit));
    expect(result.status).toBe(200);
  });

  it('answers 413 for a body just over the default limit on an ordinary route', async () => {
    const result = await send(
      'post',
      '/api/small',
      jsonOfLength(defaultLimit + 1)
    );
    expect(result).toEqual({
      status: 413,
      body: { code: 'unknown', message: 'request entity too large' },
    });
  });

  it('answers 413 at the default limit for a large body sent to an unknown path', async () => {
    const result = await send(
      'post',
      '/no/such/path',
      jsonOfLength(5 * 1024 * 1024),
      false
    );
    expect(result.status).toBe(413);
    expect(result.body.message).toBe('request entity too large');
  });

  it('names the route group and limit when it refuses a body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await send('post', '/api/small', jsonOfLength(defaultLimit + 1));
    expect(info).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'json_body_too_large',
        route: 'default',
        method: 'POST',
        limit_bytes: DEFAULT_JSON_BODY_LIMIT_BYTES,
        length: defaultLimit + 1,
      })
    );
  });

  describe.each(LARGE_JSON_ROUTES.map((route) => ({ ...route })))(
    '$method $path at $limitBytes bytes',
    ({ method, path, limitBytes }) => {
      const routeLimit = limitBytes;
      const url = concretePath(path);

      it('accepts a body just under its limit', async () => {
        const result = await send(method, url, jsonOfLength(routeLimit));
        expect(result).toEqual({
          status: 200,
          body: { parsedLength: routeLimit },
        });
      });

      it('answers 413 for a body just over its limit', async () => {
        const result = await send(method, url, jsonOfLength(routeLimit + 1));
        expect(result.status).toBe(413);
        expect(result.body.message).toBe('request entity too large');
      });

      it('answers 401 without reading a large body from a signed-out caller', async () => {
        const result = await send(method, url, jsonOfLength(routeLimit), false);
        expect(result.status).toBe(401);
      });
    }
  );
});

describe('LARGE_JSON_ROUTES', () => {
  it('lets the edited deck download carry the most field text the edit parser accepts, at three bytes a character', () => {
    const route = LARGE_JSON_ROUTES.find(
      (candidate) => candidate.path === DOWNLOAD_EDITED_APKG_PATH
    );
    const largestEmptyEdit = {
      cardId: Number.MAX_SAFE_INTEGER,
      fields: [
        { index: 1000, value: '' },
        { index: 1000, value: '' },
      ],
      deleted: false,
    };
    const envelopeBytesPerEdit = JSON.stringify(largestEmptyEdit).length + 1;
    expect(route?.limitBytes).toBeGreaterThan(
      MAX_TOTAL_FIELD_LENGTH * 3 + MAX_EDITS * envelopeBytesPerEdit
    );
  });
});

describe('routeJsonBody', () => {
  it('refuses a route that is not listed, so a limit cannot be set in two places', () => {
    expect(() => routeJsonBody('post', '/api/not-listed')).toThrow(
      'No JSON body limit is listed for POST /api/not-listed'
    );
  });
});

describe('routeJsonBodyForSignedIn', () => {
  it('refuses a route that is not listed, so a limit cannot be set in two places', () => {
    expect(() => routeJsonBodyForSignedIn('post', '/api/not-listed')).toThrow(
      'No JSON body limit is listed for POST /api/not-listed'
    );
  });
});
