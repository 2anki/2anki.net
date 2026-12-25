import { vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const compare = vi.hoisted(() => ({ calls: [] as Array<[string, string]> }));

vi.mock('../lib/misc/timingSafeStringEqual', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/misc/timingSafeStringEqual')>();
  return {
    timingSafeStringEqual: (a: string, b: string) => {
      compare.calls.push([a, b]);
      return actual.timingSafeStringEqual(a, b);
    },
  };
});

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

import AnkifyRouter from './AnkifyRouter';

const PROXY_TOKEN = 'proxy-auth-token-0123456789';
const REFUSED = { status: 401, body: { message: 'Invalid proxy auth' } };
const PAST_THE_GATE = {
  status: 401,
  body: { message: 'missing_session_token' },
};

describe('POST /api/ankify/sessions/validate proxy auth', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://test.spaces.example.com');
    compare.calls = [];
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use(AnkifyRouter());
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    vi.unstubAllEnvs();
  });

  const validate = async (proxyAuth: string | null) => {
    const res = await fetch(`${baseUrl}/api/ankify/sessions/validate`, {
      method: 'POST',
      headers: proxyAuth == null ? {} : { 'x-proxy-auth': proxyAuth },
    });
    return { status: res.status, body: await res.json() };
  };

  describe('with ANKIFY_PROXY_AUTH_TOKEN set', () => {
    beforeEach(() => {
      vi.stubEnv('ANKIFY_PROXY_AUTH_TOKEN', PROXY_TOKEN);
    });

    it.each([
      ['a missing header', null],
      ['a wrong header of the same length', 'x'.repeat(PROXY_TOKEN.length)],
      ['a wrong header of another length', 'short'],
    ])('refuses %s with 401', async (_label, header) => {
      expect(await validate(header)).toEqual(REFUSED);
    });

    it('accepts the correct header and moves on to the session token', async () => {
      expect(await validate(PROXY_TOKEN)).toEqual(PAST_THE_GATE);
    });

    it('compares the header in constant time', async () => {
      await validate('wrong');

      expect(compare.calls).toEqual([['wrong', PROXY_TOKEN]]);
    });
  });

  describe.each([
    ['unset', undefined],
    ['empty', ''],
  ])('with ANKIFY_PROXY_AUTH_TOKEN %s', (_label, value) => {
    beforeEach(() => {
      vi.stubEnv('ANKIFY_PROXY_AUTH_TOKEN', value);
    });

    it('skips the proxy check', async () => {
      expect(await validate(null)).toEqual(PAST_THE_GATE);
      expect(compare.calls).toEqual([]);
    });
  });
});
