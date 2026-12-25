import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import UsersController from './UsersControllers';
import AuthenticationService from '../services/AuthenticationService';
import type UsersService from '../services/UsersService';
import type TokenRepository from '../data_layer/TokenRepository';
import type UsersRepository from '../data_layer/UsersRepository';

function buildApp(
  endEveryAccessOf: () => Promise<void> = () =>
    Promise.reject(new Error('db down'))
) {
  const tokenRepository = {
    deleteAccessToken: () => Promise.reject(new Error('db down')),
  } as unknown as TokenRepository;
  const authService = new AuthenticationService(tokenRepository, {
    endEveryAccessOf,
  } as unknown as UsersRepository);
  const controller = new UsersController(
    {} as UsersService,
    authService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>
  );
  const app = express();
  app.post('/logout', (req, res, next) => {
    req.cookies = { token: 'session-jwt' };
    return controller.logOut(req, res, next);
  });
  app.post('/logout/all', (req, res, next) => {
    res.locals.owner = 7;
    return controller.logOutEverywhere(req, res, next);
  });
  app.use(
    (
      _err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(500).json({ message: 'failed' });
    }
  );
  return app;
}

function buildSignedInApp() {
  const tokenRepository = {
    deleteAccessToken: () => Promise.resolve(1),
  } as unknown as TokenRepository;
  const controller = new UsersController(
    {} as UsersService,
    new AuthenticationService(tokenRepository, {} as UsersRepository),
    {} as ReturnType<typeof import('../data_layer').getDatabase>
  );
  const app = express();
  app.post('/logout', (req, res, next) => {
    req.cookies = { token: 'session-jwt' };
    return controller.logOut(req, res, next);
  });
  return app;
}

async function postTo(path: string, app = buildApp()) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      redirect: 'manual',
    });
    return {
      status: res.status,
      setCookie: res.headers.get('set-cookie'),
      location: res.headers.get('location'),
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('sign-out that succeeds', () => {
  it('logOut answers 200 itself, so the result never depends on loading the landing page', async () => {
    const { status, setCookie, location } = await postTo(
      '/logout',
      buildSignedInApp()
    );

    expect(status).toBe(200);
    expect(location).toBeNull();
    expect(setCookie).toMatch(/^token=;/);
    expect(setCookie).toMatch(/HttpOnly/);
  });
});

describe('sign-out when the session delete fails', () => {
  it('logOut still clears the HttpOnly token cookie and reports the error', async () => {
    const { status, setCookie } = await postTo('/logout');

    expect(status).toBe(500);
    expect(setCookie).toMatch(/^token=;/);
    expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
  });

  it('logOutEverywhere keeps the cookie so the user can retry while signed in', async () => {
    const { status, setCookie } = await postTo('/logout/all');

    expect(status).toBe(500);
    expect(setCookie).toBeNull();
  });

  it('logOutEverywhere clears the cookie once a retry deletes every session', async () => {
    const endEveryAccessOf = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce(undefined);
    const app = buildApp(endEveryAccessOf);

    const first = await postTo('/logout/all', app);
    const retry = await postTo('/logout/all', app);

    expect(first).toEqual({ status: 500, setCookie: null, location: null });
    expect(retry.status).toBe(200);
    expect(retry.setCookie).toMatch(/^token=;/);
    expect(retry.setCookie).toMatch(/HttpOnly/);
    expect(endEveryAccessOf).toHaveBeenCalledTimes(2);
  });
});
