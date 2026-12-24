import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { SESSION_MAX_AGE_MS, sessionCookieOptions } from './session';

async function setCookieHeaderFor(options: express.CookieOptions) {
  const app = express();
  app.get('/sign-in', (_req, res) => {
    res.cookie('token', 'jwt', options);
    res.send('ok');
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/sign-in`);
    return res.headers.get('set-cookie') ?? '';
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('sessionCookieOptions', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('persists the auth cookie for 30 days, httpOnly, sameSite=lax', () => {
    process.env.NODE_ENV = 'development';
    expect(sessionCookieOptions()).toEqual({
      maxAge: SESSION_MAX_AGE_MS,
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
    });
  });

  it('sends the session cookie with HttpOnly so page scripts cannot read it', async () => {
    process.env.NODE_ENV = 'production';
    const header = await setCookieHeaderFor(sessionCookieOptions());
    expect(header.split(/;\s*/)).toEqual(
      expect.arrayContaining([
        'HttpOnly',
        'Secure',
        'SameSite=Lax',
        `Max-Age=${SESSION_MAX_AGE_MS / 1000}`,
      ])
    );
  });

  it('marks the cookie secure in production', () => {
    process.env.NODE_ENV = 'production';
    expect(sessionCookieOptions().secure).toBe(true);
  });

  it('scopes the auth cookie to the host that set it, so a session on an old 2anki address does not follow the visitor to 2anki.net', () => {
    process.env.NODE_ENV = 'production';
    expect(sessionCookieOptions()).not.toHaveProperty('domain');
  });

  it('leaves the cookie insecure outside production so local http dev stays signed in', () => {
    process.env.NODE_ENV = 'test';
    expect(sessionCookieOptions().secure).toBe(false);
  });
});
