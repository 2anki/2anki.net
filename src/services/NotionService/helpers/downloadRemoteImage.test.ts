import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import {
  MAX_REMOTE_IMAGE_BYTES,
  MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT,
  REMOTE_IMAGE_IDLE_TIMEOUT_MS,
  createRemoteImageDownloader,
} from './downloadRemoteImage';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

const stub = vi.hoisted(() => ({
  origin: '',
  gets: 0,
  timeouts: [] as Array<number | undefined>,
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  const real = (actual as unknown as { default: typeof actual }).default;
  return {
    __esModule: true,
    default: {
      isAxiosError: actual.isAxiosError,
      get: (url: string, config: AxiosRequestConfig = {}) => {
        stub.gets += 1;
        stub.timeouts.push(config.timeout);
        return real.get(`${stub.origin}${new URL(url).pathname}`, {
          ...config,
          lookup: undefined,
        });
      },
    },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedLookup = dns.promises.lookup as Mock;

const CHUNK = Buffer.alloc(64 * 1024, 9);

const openSockets = new Set<Socket>();
const heldResponses: http.ServerResponse[] = [];
let endlessClosed: Promise<void> = Promise.resolve();

function streamWithoutLength(
  response: http.ServerResponse,
  totalBytes: number
): void {
  response.writeHead(200, { 'content-type': 'image/png' });
  let sent = 0;
  const writeMore = () => {
    while (sent < totalBytes) {
      if (response.destroyed) return;
      const piece = CHUNK.subarray(
        0,
        Math.min(CHUNK.length, totalBytes - sent)
      );
      sent += piece.length;
      if (!response.write(piece)) {
        response.once('drain', writeMore);
        return;
      }
    }
    response.end();
  };
  writeMore();
}

const serverEvents: string[] = [];

const server = http.createServer((request, response) => {
  serverEvents.push(`arrived ${request.url}`);
  if (request.url === '/at-limit.png') {
    streamWithoutLength(response, MAX_REMOTE_IMAGE_BYTES);
    return;
  }
  if (request.url === '/endless.png') {
    endlessClosed = new Promise<void>((resolve) =>
      response.on('close', () => resolve())
    );
    streamWithoutLength(response, Number.POSITIVE_INFINITY);
    return;
  }
  if (request.url?.startsWith('/hung/')) {
    return;
  }
  if (request.url?.startsWith('/held/')) {
    heldResponses.push(response);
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
  stub.gets = 0;
  stub.timeouts.length = 0;
  heldResponses.length = 0;
  serverEvents.length = 0;
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

describe('createRemoteImageDownloader', () => {
  test('sets the limit at 50 MB per image and 5 downloads in flight', () => {
    expect(MAX_REMOTE_IMAGE_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT).toBe(5);
  });

  test('returns an image of exactly 50 MB sent without a content length', async () => {
    const download = createRemoteImageDownloader();

    const bytes = await download(
      'https://images.example.test/at-limit.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    );

    expect(bytes?.length).toBe(MAX_REMOTE_IMAGE_BYTES);
  });

  test('stops reading a body with no content length once it passes 50 MB', async () => {
    const download = createRemoteImageDownloader();

    const error = await download(
      'https://images.example.test/endless.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RemoteMediaTooLargeError);
    await endlessClosed;
  });

  test('rejects a non-base64 SVG data URL over 50 MB without a request', async () => {
    const download = createRemoteImageDownloader();
    const url = `data:image/svg+xml,${'a'.repeat(MAX_REMOTE_IMAGE_BYTES + 1)}`;

    await expect(
      download(url, REMOTE_IMAGE_IDLE_TIMEOUT_MS)
    ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    expect(stub.gets).toBe(0);
  });

  test('starts a sixth download only once one of five in flight finishes', async () => {
    const urls = Array.from(
      { length: MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT + 1 },
      (_, index) => `https://images.example.test/held/${index}.png`
    );

    const download = createRemoteImageDownloader();

    const downloads = urls.map((url) =>
      download(url, REMOTE_IMAGE_IDLE_TIMEOUT_MS)
    );

    await vi.waitFor(() =>
      expect(heldResponses).toHaveLength(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT)
    );
    const probe = await createRemoteImageDownloader()(
      'https://images.example.test/settle-probe.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    );
    expect(probe?.length).toBe(CHUNK.length);
    expect(serverEvents).toEqual(
      urls
        .slice(0, MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT)
        .map((url) => `arrived ${new URL(url).pathname}`)
        .concat('arrived /settle-probe.png')
    );

    heldResponses[0].once('finish', () =>
      serverEvents.push(`ended ${urls[0]}`)
    );
    heldResponses[0].writeHead(200, { 'content-type': 'image/png' });
    heldResponses[0].end(CHUNK);

    await vi.waitFor(() =>
      expect(heldResponses).toHaveLength(
        MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT + 1
      )
    );
    const sixthPath = new URL(urls[MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT])
      .pathname;
    expect(serverEvents.indexOf(`arrived ${sixthPath}`)).toBeGreaterThan(
      serverEvents.indexOf(`ended ${urls[0]}`)
    );
    expect(serverEvents.indexOf(`ended ${urls[0]}`)).toBeGreaterThan(-1);
    for (const response of heldResponses.slice(1)) {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.end(CHUNK);
    }
    const results = await Promise.all(downloads);
    expect(results.map((bytes) => bytes?.length)).toEqual(
      urls.map(() => CHUNK.length)
    );
  });

  test('passes the idle timeout to the request', async () => {
    const download = createRemoteImageDownloader();

    await download(
      'https://images.example.test/small.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    );

    expect(stub.timeouts).toEqual([REMOTE_IMAGE_IDLE_TIMEOUT_MS]);
  });

  test('lets a second upload download while the first holds all five slots on hung hosts', async () => {
    const firstUpload = createRemoteImageDownloader();
    const secondUpload = createRemoteImageDownloader();
    const hung = Array.from(
      { length: MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT },
      (_, index) =>
        firstUpload(
          `https://images.example.test/hung/${index}.png`,
          REMOTE_IMAGE_IDLE_TIMEOUT_MS
        ).catch((caught: unknown) => caught)
    );
    await vi.waitFor(() =>
      expect(stub.gets).toBe(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT)
    );

    const bytes = await secondUpload(
      'https://images.example.test/small.png',
      REMOTE_IMAGE_IDLE_TIMEOUT_MS
    );

    expect(bytes?.length).toBe(CHUNK.length);
    expect(stub.gets).toBe(MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT + 1);
    for (const socket of openSockets) socket.destroy();
    await Promise.all(hung);
  });
});
