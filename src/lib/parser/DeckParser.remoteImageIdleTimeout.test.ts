import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser, REMOTE_IMAGE_IDLE_TIMEOUT_MS } from './DeckParser';
import Workspace from './WorkSpace';
import { REMOTE_MEDIA_DEADLINE_MS } from '../../services/NotionService/helpers/mediaDownloadLimits';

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

const IMAGE_HOST = 'https://images.example.test';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const openSockets = new Set<Socket>();
let onSilentRequest: () => void = () => {};

const server = http.createServer((request, response) => {
  if (request.url === '/silent.png') {
    onSilentRequest();
    return;
  }
  response.writeHead(200, { 'content-type': 'image/png' });
  response.end(PNG_BYTES);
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
  setupTests();
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function buildParser(imageUrl: string) {
  const html = `<html><head><title>Deck</title></head><body><article>
<ul class="toggle"><li><details open="">
  <summary>Question</summary>
  <div><img src="${imageUrl}" /></div>
</details></li></ul>
</article></body></html>`;
  const workspace = new Workspace(true, 'fs');
  return new DeckParser({
    name: 'deck.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [{ name: 'deck.html', contents: html }],
    noLimits: true,
    workspace,
  });
}

describe('remote image idle timeout', () => {
  test('waits on a silent image host for the whole 15 minute deadline, then keeps the link and counts the drop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const silentUrl = `${IMAGE_HOST}/silent.png`;
    const requestArrived = new Promise<void>((resolve) => {
      onSilentRequest = resolve;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const parser = buildParser(silentUrl);
    let settled = false;
    const written = parser
      .writeDeckInfo(new Workspace(true, 'fs'))
      .finally(() => {
        settled = true;
      });

    await requestArrived;
    await vi.advanceTimersByTimeAsync(REMOTE_IMAGE_IDLE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await written;

    const card = parser.payload[0].cards[0];
    expect(card.back).toContain(silentUrl);
    expect(card.media).toHaveLength(0);
    expect(parser.droppedImageCount).toBe(1);
    expect(parser.expiredNotionImageCount).toBe(0);
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain(
      '[remote-images] an image took longer than 900 s to download; the card keeps its link'
    );
    expect(lines.some((line) => line.includes(IMAGE_HOST))).toBe(false);
  });

  test('embeds an image from a host that answers', async () => {
    const parser = buildParser(`${IMAGE_HOST}/prompt.png`);

    await parser.writeDeckInfo(new Workspace(true, 'fs'));

    const card = parser.payload[0].cards[0];
    expect(card.back).not.toContain(IMAGE_HOST);
    expect(card.media).toHaveLength(1);
    expect(parser.droppedImageCount).toBe(0);
  });

  test('idle timeout and deadline are no shorter than the time the proxy waits for an upload, so no upload answered today loses an image', () => {
    const script = fs.readFileSync(
      path.join(__dirname, '../../../scripts/deploy-blue-green.sh'),
      'utf8'
    );
    const proxySeconds =
      /UPLOAD_PROXY_TIMEOUT_SECONDS="\$\{UPLOAD_PROXY_TIMEOUT_SECONDS:-(\d+)\}"/.exec(
        script
      )?.[1];

    expect(proxySeconds).toBe('900');
    expect(REMOTE_IMAGE_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(
      Number(proxySeconds) * 1000
    );
    expect(REMOTE_MEDIA_DEADLINE_MS).toBeGreaterThanOrEqual(
      Number(proxySeconds) * 1000
    );
  });
});
