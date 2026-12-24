import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import UsersController from './UsersControllers';
import AuthenticationService from '../services/AuthenticationService';
import type UsersService from '../services/UsersService';
import type TokenRepository from '../data_layer/TokenRepository';
import type UsersRepository from '../data_layer/UsersRepository';

function buildApp() {
  const tokenRepository = {
    deleteAccessToken: () => Promise.reject(new Error('db down')),
    deleteAllForOwner: () => Promise.reject(new Error('db down')),
  } as unknown as TokenRepository;
  const authService = new AuthenticationService(
    tokenRepository,
    {} as UsersRepository
  );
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

async function postTo(path: string) {
  const server = http.createServer(buildApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      redirect: 'manual',
    });
    return { status: res.status, setCookie: res.headers.get('set-cookie') };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('sign-out when the session delete fails', () => {
  it.each([
    ['logOut', '/logout'],
    ['logOutEverywhere', '/logout/all'],
  ] as const)(
    '%s still clears the HttpOnly token cookie and reports the error',
    async (_name, path) => {
      const { status, setCookie } = await postTo(path);

      expect(status).toBe(500);
      expect(setCookie).toMatch(/^token=;/);
      expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
      expect(setCookie).toMatch(/HttpOnly/);
      expect(setCookie).toMatch(/SameSite=Lax/);
    }
  );
});
