import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import { downloadMediaOrSkip } from '../../services/NotionService/helpers/downloadMediaOrSkip';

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

const CHUNK = Buffer.alloc(64 * 1024, 3);
const SIGNED_QUERY = '?X-Amz-Signature=secret-signature&expirationTimestamp=1';

const openSockets = new Set<Socket>();

const server = http.createServer((request, response) => {
  if (request.url === '/f/broken.png') {
    request.socket.destroy();
    return;
  }
  response.writeHead(200, { 'content-type': 'image/png' });
  const writeMore = () => {
    let accepted = true;
    while (accepted && !response.destroyed) {
      accepted = response.write(CHUNK);
    }
    if (!response.destroyed) response.once('drain', writeMore);
  };
  writeMore();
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
  vi.restoreAllMocks();
});

function toggleWithImage(imageUrl: string) {
  return `<html><head><title>Deck</title></head><body><article>
<ul class="toggle"><li><details open="">
  <summary>Question</summary>
  <div><img src="${imageUrl}" /></div>
</details></li></ul>
</article></body></html>`;
}

function buildParser(imageUrl: string, noLimits: boolean) {
  return new DeckParser({
    name: 'deck.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [{ name: 'deck.html', contents: toggleWithImage(imageUrl) }],
    noLimits,
    workspace: new Workspace(true, 'fs'),
  });
}

async function convert(imageUrl: string, noLimits = true) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const parser = buildParser(imageUrl, noLimits);
  await parser.writeDeckInfo(new Workspace(true, 'fs'));
  return {
    parser,
    card: parser.payload[0].cards[0],
    lines: warn.mock.calls.map((call) => String(call[0])),
  };
}

describe('remote image size limit', () => {
  test.each([
    ['a paying', true],
    ['a free or signed-out', false],
  ])(
    'skips an image over 50 MB for %s user, keeps its link and still builds the card',
    async (_who, noLimits) => {
      const url = 'https://images.example.test/huge.png';

      const { parser, card, lines } = await convert(url, noLimits);

      expect(card.back).toContain(url);
      expect(card.media).toHaveLength(0);
      expect(parser.droppedImageCount).toBe(1);
      expect(lines).toContain(
        '[remote-images] an image is over the 50 MB limit; the card keeps its link'
      );
      expect(lines.some((line) => line.includes('images.example.test'))).toBe(
        false
      );
    }
  );

  test('does not report an oversize Notion image as an expired export link', async () => {
    const url = `https://file.notion.so/f/huge.png${SIGNED_QUERY}`;

    const { parser } = await convert(url);

    expect(parser.droppedImageCount).toBe(1);
    expect(parser.expiredNotionImageCount).toBe(0);
  });
});

describe('inline data URL image over the size limit', () => {
  test('keeps a non-base64 SVG data URL inline on the card and builds it', async () => {
    const maxBytes = 1024;
    const url = `data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E${'a'.repeat(maxBytes)}`;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parser = new DeckParser({
      name: 'deck.html',
      settings: new CardOption({ cherry: 'false' }),
      files: [{ name: 'deck.html', contents: toggleWithImage(url) }],
      noLimits: true,
      workspace: new Workspace(true, 'fs'),
      remoteImageDownloads: (imageUrl, idleTimeoutMs) =>
        downloadMediaOrSkip(imageUrl, {
          maxBytes,
          deadlineMs: 60_000,
          idleTimeoutMs,
        }),
    });

    await parser.writeDeckInfo(new Workspace(true, 'fs'));

    const card = parser.payload[0].cards[0];
    expect(card.back).toContain(`src="${url}"`);
    expect(card.media).toHaveLength(0);
    expect(parser.droppedImageCount).toBe(1);
    expect(warn.mock.calls.map((call) => String(call[0]))).toContain(
      '[remote-images] an image is over the 50 MB limit; the card keeps its link'
    );
  });
});

describe('remote image fetch failure log', () => {
  test('names the image without its signed query string', async () => {
    const url = `https://file.notion.so/f/broken.png${SIGNED_QUERY}`;

    const { parser, lines } = await convert(url);

    expect(parser.droppedImageCount).toBe(1);
    expect(lines).toContain(
      'Failed to fetch remote image https://file.notion.so/f/broken.png'
    );
    expect(lines.some((line) => line.includes('secret-signature'))).toBe(false);
  });
});
