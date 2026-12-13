import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { downloadMediaOrSkip } from './downloadMediaOrSkip';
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

const MAX_BYTES = 2048;
const LIMITS = { maxBytes: MAX_BYTES, deadlineMs: 60_000 };
const AT_CAP = Buffer.alloc(MAX_BYTES, 3);
const ONE_OVER_CAP = Buffer.alloc(MAX_BYTES + 1, 3);

const openSockets = new Set<Socket>();

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'audio/mpeg' });
  response.end(request.url === '/at-cap.mp3' ? AT_CAP : ONE_OVER_CAP);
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

describe('downloadMediaOrSkip at the size cap', () => {
  test('returns a body of exactly the cap', async () => {
    const result = await downloadMediaOrSkip(
      'https://files.example.test/at-cap.mp3',
      LIMITS
    );

    expect(result).toEqual(AT_CAP);
  });

  test('refuses a body one byte over the cap', async () => {
    const error = await downloadMediaOrSkip(
      'https://files.example.test/one-over-cap.mp3',
      LIMITS
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RemoteMediaTooLargeError);
    expect((error as RemoteMediaTooLargeError).limitBytes).toBe(MAX_BYTES);
  });
});
