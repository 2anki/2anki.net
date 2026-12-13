import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import {
  downloadMediaOrSkip,
  isRemoteFetchTimeout,
} from './downloadMediaOrSkip';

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

const IDLE_MS = 300;
const PIECE = Buffer.alloc(1024, 7);
const PIECES = 12;
const PIECE_GAP_MS = 100;

const openSockets = new Set<Socket>();

const server = http.createServer((request, response) => {
  if (request.url === '/silent.png') return;
  if (request.url === '/stalls-mid-body.png') {
    response.writeHead(200, { 'content-type': 'image/png' });
    response.write(PIECE);
    return;
  }
  if (request.url === '/slow-but-steady.png') {
    response.writeHead(200, { 'content-type': 'image/png' });
    let sent = 0;
    const timer = setInterval(() => {
      response.write(PIECE);
      sent++;
      if (sent === PIECES) {
        clearInterval(timer);
        response.end();
      }
    }, PIECE_GAP_MS);
    response.on('close', () => clearInterval(timer));
    return;
  }
  response.writeHead(200, { 'content-type': 'image/png' });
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
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

describe('downloadMediaOrSkip with an idle timeout', () => {
  test('gives up on a host that accepts the request and never answers', async () => {
    const error = await downloadMediaOrSkip(
      'https://images.example.test/silent.png',
      { maxBytes: 1024 * 1024, deadlineMs: 60_000, idleTimeoutMs: IDLE_MS }
    ).catch((caught: unknown) => caught);

    expect(isRemoteFetchTimeout(error)).toBe(true);
  });

  test('gives up on a host that goes quiet in the middle of the body', async () => {
    const error = await downloadMediaOrSkip(
      'https://images.example.test/stalls-mid-body.png',
      { maxBytes: 1024 * 1024, deadlineMs: 60_000, idleTimeoutMs: IDLE_MS }
    ).catch((caught: unknown) => caught);

    expect(isRemoteFetchTimeout(error)).toBe(true);
  });

  test('returns the whole body of a host that takes longer than the idle timeout but never pauses that long', async () => {
    const result = await downloadMediaOrSkip(
      'https://images.example.test/slow-but-steady.png',
      { maxBytes: 1024 * 1024, deadlineMs: 60_000, idleTimeoutMs: IDLE_MS }
    );

    expect(PIECES * PIECE_GAP_MS).toBeGreaterThan(3 * IDLE_MS);
    expect(result).toEqual(Buffer.concat(Array(PIECES).fill(PIECE)));
  });

  test('returns the body of a prompt host', async () => {
    const result = await downloadMediaOrSkip(
      'https://images.example.test/prompt.png',
      { maxBytes: 1024 * 1024, deadlineMs: 60_000, idleTimeoutMs: IDLE_MS }
    );

    expect(result).toEqual(PIECE);
  });
});

describe('isRemoteFetchTimeout', () => {
  test('does not read a refused connection as a timeout', async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve)
    );
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const origin = stub.origin;
    stub.origin = `http://127.0.0.1:${port}`;

    const error = await downloadMediaOrSkip(
      'https://images.example.test/refused.png',
      { maxBytes: 1024 * 1024, deadlineMs: 60_000, idleTimeoutMs: IDLE_MS }
    ).catch((caught: unknown) => caught);
    stub.origin = origin;

    expect(error).toBeInstanceOf(Error);
    expect(isRemoteFetchTimeout(error)).toBe(false);
  });
});
