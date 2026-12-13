import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { downloadMediaOrSkip } from './downloadMediaOrSkip';
import { RemoteMediaDeadlineError } from './RemoteMediaDeadlineError';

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

const DEADLINE_MS = 400;
const PIECE = Buffer.alloc(1024, 7);
const PIECES = 12;
const PIECE_GAP_MS = 100;
const LIMITS = { maxBytes: 1024 * 1024, deadlineMs: DEADLINE_MS };

const openSockets = new Set<Socket>();
const closedEarly: string[] = [];

const server = http.createServer((request, response) => {
  if (request.url === '/slow-but-steady.mp3') {
    response.writeHead(200, { 'content-type': 'audio/mpeg' });
    let sent = 0;
    const timer = setInterval(() => {
      response.write(PIECE);
      sent++;
      if (sent === PIECES) {
        clearInterval(timer);
        response.end();
      }
    }, PIECE_GAP_MS);
    response.on('close', () => {
      clearInterval(timer);
      if (sent < PIECES) closedEarly.push(request.url ?? '');
    });
    return;
  }
  response.writeHead(200, { 'content-type': 'audio/mpeg' });
  response.end(PIECE);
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
  closedEarly.length = 0;
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

describe('downloadMediaOrSkip with a total deadline', () => {
  test('gives up on a host that keeps sending past the deadline and reports the time limit', async () => {
    const error = await downloadMediaOrSkip(
      'https://files.example.test/slow-but-steady.mp3',
      LIMITS
    ).catch((caught: unknown) => caught);

    expect(PIECES * PIECE_GAP_MS).toBeGreaterThan(2 * DEADLINE_MS);
    expect(error).toBeInstanceOf(RemoteMediaDeadlineError);
    expect((error as RemoteMediaDeadlineError).limitMs).toBe(DEADLINE_MS);
  });

  test('closes the connection to the host once the deadline passes', async () => {
    await downloadMediaOrSkip(
      'https://files.example.test/slow-but-steady.mp3',
      LIMITS
    ).catch(() => null);
    await vi.waitFor(() =>
      expect(closedEarly).toEqual(['/slow-but-steady.mp3'])
    );
  });

  test('gives up when the host name lookup never answers', async () => {
    mockedLookup.mockImplementation(() => new Promise(() => {}));

    const error = await downloadMediaOrSkip(
      'https://files.example.test/prompt.mp3',
      LIMITS
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RemoteMediaDeadlineError);
  });

  test('returns the body of a host that finishes inside the deadline', async () => {
    const result = await downloadMediaOrSkip(
      'https://files.example.test/prompt.mp3',
      LIMITS
    );

    expect(result).toEqual(PIECE);
  });
});
