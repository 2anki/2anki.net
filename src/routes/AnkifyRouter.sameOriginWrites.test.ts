import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const accessCheck = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAnkifyAccess', () => ({
  __esModule: true,
  default: (
    _req: unknown,
    res: { status: (code: number) => { end: () => void } }
  ) => {
    accessCheck();
    res.status(204).end();
  },
}));

import AnkifyRouter from './AnkifyRouter';

const GUARDED_WRITES: ReadonlyArray<readonly ['POST' | 'PATCH', string]> = [
  ['POST', '/api/ankify/clients'],
  ['POST', '/api/ankify/dispatch'],
  ['POST', '/api/ankify/clients/respin'],
  ['POST', '/api/ankify/clients/3/reissue-session'],
  ['POST', '/api/ankify/exports/review-data'],
  ['POST', '/api/ankify/exports/schedule'],
  ['POST', '/api/ankify/subscriptions'],
  ['POST', '/api/ankify/subscriptions/3/refresh'],
  ['POST', '/api/ankify/conflicts/3/resolve'],
  ['POST', '/api/ankify/conflicts/3/open-in-anki'],
  ['POST', '/api/ankify/notion/databases'],
  ['POST', '/api/ankify/gui-deck-overview'],
  ['PATCH', '/api/ankify/leeches/3'],
  ['POST', '/api/ankify/leeches/3/return-to-review'],
  ['POST', '/api/ankify/review-grade'],
];

async function send(
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string
) {
  const app = express();
  app.use(express.json());
  app.use(AnkifyRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const REFUSED_REQUESTS = [
  [
    'a form post',
    { 'content-type': 'application/x-www-form-urlencoded' },
    'a=1',
  ],
  ['a text/plain post', { 'content-type': 'text/plain' }, '{}'],
  [
    'a JSON post the browser marks same-site, from a sibling subdomain',
    { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' },
    '{}',
  ],
  [
    'a JSON post the browser marks cross-site',
    { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    '{}',
  ],
] as const;

const ADMITTED_REQUESTS = [
  [
    'a JSON request the browser marks same-origin, as the Ankify page sends',
    { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
  ],
  [
    'a JSON request with no Sec-Fetch-Site, as an older browser or a native client sends',
    { 'content-type': 'application/json; charset=utf-8' },
  ],
] as const;

describe.each(GUARDED_WRITES)(
  'AnkifyRouter %s %s origin check',
  (method, path) => {
    beforeEach(() => {
      process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
      process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
      accessCheck.mockReset();
    });

    it.each(REFUSED_REQUESTS)(
      'refuses %s before the access check',
      async (_label, headers, body) => {
        const response = await send(method, path, { ...headers }, body);

        expect(response.status).toBe(403);
        expect(accessCheck).not.toHaveBeenCalled();
      }
    );

    it.each(ADMITTED_REQUESTS)(
      'admits %s to the access check',
      async (_label, headers) => {
        const response = await send(method, path, { ...headers }, '{}');

        expect(response.status).toBe(204);
        expect(accessCheck).toHaveBeenCalledTimes(1);
      }
    );
  }
);
