import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import { AddressInfo } from 'node:net';

import IapRouter from '../IapRouter';

const KEPT_ORIGINS = [
  'https://2anki.net',
  'https://2anki.com',
  'https://notion.2anki.com',
  'https://dev.notion2anki.alemayhu.com',
];

const REMOVED_ORIGINS = [
  'https://dev.2anki.net',
  'https://notion.2anki.net',
  'https://dev.notion.2anki.net',
  'https://staging.2anki.net',
  'https://app.2anki.net',
  'https://templates.2anki.net',
];

const UNKNOWN_ORIGIN = 'https://unknown.example';

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(IapRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const redeem = (headers: Record<string, string>) =>
  fetch(`${baseUrl}/api/iap/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jws: 'x', product_id: 'y' }),
  });

const describeResponse = async (response: Response) => ({
  status: response.status,
  allowOrigin: response.headers.get('access-control-allow-origin'),
  body: await response.text(),
});

describe('RequireAllowedOrigin on POST /api/iap/redeem', () => {
  it.each(KEPT_ORIGINS)(
    'lets a request from %s through with its CORS header',
    async (origin) => {
      const result = await describeResponse(await redeem({ origin }));

      expect(result).toEqual({
        status: 401,
        allowOrigin: origin,
        body: JSON.stringify({ message: 'Authentication required' }),
      });
    }
  );

  it('refuses an unknown origin with 403 and no CORS header', async () => {
    const result = await describeResponse(
      await redeem({ origin: UNKNOWN_ORIGIN })
    );

    expect(result).toEqual({ status: 403, allowOrigin: null, body: '' });
  });

  it.each(REMOVED_ORIGINS)(
    'refuses %s the same way as an unknown origin',
    async (origin) => {
      const unknown = await describeResponse(
        await redeem({ origin: UNKNOWN_ORIGIN })
      );
      const removed = await describeResponse(await redeem({ origin }));

      expect(removed).toEqual(unknown);
    }
  );

  it('answers a request with no Origin header with 400 unknown origin', async () => {
    const result = await describeResponse(await redeem({}));

    expect(result).toEqual({
      status: 400,
      allowOrigin: null,
      body: 'unknown origin',
    });
  });
});
