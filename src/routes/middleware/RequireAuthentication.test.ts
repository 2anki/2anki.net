import { vi, type Mock } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { AddressInfo } from 'node:net';

import RequireAuthentication, {
  RequireAuthenticationOrLogin,
} from './RequireAuthentication';
import { configureUserLocal } from './configureUserLocal';

vi.mock('../../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));
vi.mock('./configureUserLocal', () => ({ configureUserLocal: vi.fn() }));

const configureUserLocalMock = configureUserLocal as unknown as Mock;

interface FakeResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  locals: Record<string, unknown>;
  status: Mock;
  json: Mock;
  redirect: Mock;
  setHeader: Mock;
}

const makeResponse = (): FakeResponse => {
  const state = {
    statusCode: 200,
    body: undefined,
    headers: {},
    locals: {},
  } as FakeResponse;
  state.status = vi.fn((code: number) => {
    state.statusCode = code;
    return state;
  });
  state.json = vi.fn((body: unknown) => {
    state.body = body;
    return state;
  });
  state.redirect = vi.fn();
  state.setHeader = vi.fn((name: string, value: string) => {
    state.headers[name] = value;
  });
  return state;
};

const makeRequest = (
  overrides: Partial<express.Request> = {}
): express.Request =>
  ({
    method: 'GET',
    headers: {},
    cookies: {},
    originalUrl: '/api/download/u/abc',
    ...overrides,
  }) as unknown as express.Request;

const signIn = (owner: number) =>
  configureUserLocalMock.mockImplementation(
    async (_req, res: express.Response) => {
      res.locals.owner = owner;
    }
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe('RequireAuthenticationOrLogin', () => {
  it('calls next when the request is authenticated', async () => {
    signIn(42);
    const res = makeResponse();
    const next = vi.fn();

    await RequireAuthenticationOrLogin(
      makeRequest(),
      res as unknown as express.Response,
      next
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('redirects an unauthenticated browser navigation to login with the download target', async () => {
    const res = makeResponse();
    const next = vi.fn();

    await RequireAuthenticationOrLogin(
      makeRequest({ headers: { accept: 'text/html' } } as never),
      res as unknown as express.Response,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      '/login?redirect=%2Fapi%2Fdownload%2Fu%2Fabc'
    );
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['Vary']).toBe('Accept');
  });

  it('returns 401 JSON to an unauthenticated API client', async () => {
    const res = makeResponse();
    const next = vi.fn();

    await RequireAuthenticationOrLogin(
      makeRequest({ headers: { accept: 'application/json' } } as never),
      res as unknown as express.Response,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Authentication required' });
  });

  it('falls back to a bare /login for an off-site redirect target (no open redirect)', async () => {
    const res = makeResponse();
    const next = vi.fn();

    await RequireAuthenticationOrLogin(
      makeRequest({
        headers: { accept: 'text/html' },
        originalUrl: '//evil.example/api/download/u/abc',
      } as never),
      res as unknown as express.Response,
      next
    );

    expect(res.redirect).toHaveBeenCalledWith(302, '/login');
  });
});

describe('RequireAuthentication', () => {
  it('returns 401 JSON even for a browser navigation (rail-path contract unchanged)', async () => {
    const res = makeResponse();
    const next = vi.fn();

    await RequireAuthentication(
      makeRequest({ headers: { accept: 'text/html' } } as never),
      res as unknown as express.Response,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Authentication required' });
  });
});

describe('RequireAuthentication over HTTP', () => {
  const requestProtected = async (headers: Record<string, string>) => {
    const app = express();
    app.use(cookieParser());
    app.get('/protected', RequireAuthentication, (_req, res) => {
      res.status(200).json({ ok: true });
    });
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      return await fetch(`http://127.0.0.1:${port}/protected`, { headers });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  it('clears a session cookie that no longer signs anyone in', async () => {
    const response = await requestProtected({ cookie: 'token=revoked-jwt' });

    expect(response.status).toBe(401);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^token=;/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('sets no cookie on a 401 for a Bearer-token caller', async () => {
    const response = await requestProtected({
      authorization: 'Bearer some-api-token',
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('keeps the cookie of a signed-in request', async () => {
    signIn(42);
    const response = await requestProtected({ cookie: 'token=live-jwt' });

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
