import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import {
  MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT,
  REMOTE_IMAGE_IDLE_TIMEOUT_MS,
  createRemoteImageDownloader,
} from './downloadRemoteImage';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

const stub = vi.hoisted(() => ({ origin: '' }));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  const real = (actual as unknown as { default: typeof actual }).default;
  return {
    __esModule: true,
    default: {
      isAxiosError: actual.isAxiosError,
      get: (url: string, config: AxiosRequestConfig = {}) =>
        real.get(`${stub.origin}${new URL(url).pathname}`, {
          ...config,
          lookup: undefined,
        }),
    },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedLookup = dns.promises.lookup as Mock;

const CHUNK = Buffer.alloc(64 * 1024, 7);

const openSockets = new Set<Socket>();

function streamUntilClosed(response: http.ServerResponse): void {
  response.writeHead(200, { 'content-type': 'image/png' });
  const writeMore = () => {
    while (!response.destroyed) {
      if (!response.write(CHUNK)) {
        response.once('drain', writeMore);
        return;
      }
    }
  };
  writeMore();
}

const server = http.createServer((request, response) => {
  if (request.url?.startsWith('/reset/')) {
    request.socket.destroy();
    return;
  }
  if (request.url?.startsWith('/oversize/')) {
    streamUntilClosed(response);
    return;
  }
  response.writeHead(200, { 'content-type': 'image/png' });
  response.end(CHUNK);
});

server.on('connection', (socket) => {
  openSockets.add(socket);
  socket.on('close', () => openSockets.delete(socket));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stub.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const socket of openSockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

describe('createRemoteImageDownloader slot release', () => {
  test('still downloads after five dropped connections and five images over the limit', async () => {
    const download = createRemoteImageDownloader();
    const failingUrls = Array.from(
      { length: MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT },
      (_, index) => [
        `https://images.example.test/reset/${index}.png`,
        `https://images.example.test/oversize/${index}.png`,
      ]
    ).flat();

    const failures = await Promise.all(
      failingUrls.map((url) =>
        download(url, REMOTE_IMAGE_IDLE_TIMEOUT_MS).then(
          () => 'resolved',
          (caught: unknown) =>
            caught instanceof RemoteMediaTooLargeError
              ? 'too large'
              : 'connection error'
        )
      )
    );

    expect(failures).toEqual(
      failingUrls.map((url) =>
        url.includes('/oversize/') ? 'too large' : 'connection error'
      )
    );

    const bytes = await download(
      'https://images.example.test/after-failures.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    );

    expect(bytes?.length).toBe(CHUNK.length);
  });
});
