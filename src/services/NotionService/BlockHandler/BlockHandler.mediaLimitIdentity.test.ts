import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { vi, type Mock } from 'vitest';
import type { AxiosRequestConfig } from 'axios';
import dns from 'dns';
import { AudioBlockObjectResponse } from '@notionhq/client/build/src/api-endpoints';

import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import Note from '../../../lib/parser/Note';
import ParserRules from '../../../lib/parser/ParserRules';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import getUniqueFileName from '../../../lib/misc/getUniqueFileName';
import { setupTests } from '../../../test/configure-jest';
import MockNotionAPI from '../_mock/MockNotionAPI';
import BlockHandler from './BlockHandler';

const stub = vi.hoisted(() => ({ origin: '', oversize: false }));

vi.mock('../helpers/isTesting', () => ({
  __esModule: true,
  default: vi.fn(() => false),
}));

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

const AUDIO_CAP_BYTES = 100 * 1024 * 1024;
const CHUNK = Buffer.alloc(1024 * 1024, 7);
const SMALL_AUDIO = Buffer.from('audio-bytes');

const openSockets = new Set<Socket>();
const oversizeBytesSent: number[] = [];

function streamPastTheCap(response: http.ServerResponse): void {
  let sent = 0;
  let closed = false;
  response.on('close', () => {
    closed = true;
    oversizeBytesSent.push(sent);
  });
  const writeMore = (): void => {
    while (!closed && sent <= AUDIO_CAP_BYTES) {
      sent += CHUNK.length;
      if (!response.write(CHUNK)) {
        response.once('drain', writeMore);
        return;
      }
    }
    if (!closed) response.end();
  };
  writeMore();
}

const server = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'audio/mpeg' });
  if (stub.oversize) {
    streamPastTheCap(response);
    return;
  }
  response.end(SMALL_AUDIO);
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

const AUDIO_URL = 'https://notion.s3/lecture.mp3';

function toggle(id: string, summary: string) {
  return {
    object: 'block' as const,
    id,
    parent: { type: 'page_id' as const, page_id: 'page-id' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user' as const, id: 'user-id' },
    last_edited_by: { object: 'user' as const, id: 'user-id' },
    has_children: true,
    archived: false,
    in_trash: false,
    type: 'toggle' as const,
    toggle: {
      rich_text:
        summary === ''
          ? []
          : [
              {
                type: 'text' as const,
                text: { content: summary, link: null },
                annotations: {
                  bold: false,
                  italic: false,
                  strikethrough: false,
                  underline: false,
                  code: false,
                  color: 'default' as const,
                },
                plain_text: summary,
                href: null,
              },
            ],
      color: 'default' as const,
    },
  };
}

function audioChild(): AudioBlockObjectResponse {
  return {
    object: 'block',
    id: 'audio-child',
    parent: { type: 'block_id', block_id: 'toggle-1' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'user-id' },
    last_edited_by: { object: 'user', id: 'user-id' },
    has_children: false,
    archived: false,
    in_trash: false,
    type: 'audio',
    audio: {
      type: 'file',
      file: { url: AUDIO_URL, expiry_time: '' },
      caption: [],
    },
  } as unknown as AudioBlockObjectResponse;
}

class ChildStubApi extends MockNotionAPI {
  constructor(private readonly children: unknown[]) {
    super(process.env.NOTION_KEY!, '3');
  }

  async getBlocks(
    params: Parameters<MockNotionAPI['getBlocks']>[0]
  ): ReturnType<MockNotionAPI['getBlocks']> {
    return {
      type: 'block',
      block: {},
      object: 'list',
      next_cursor: null,
      has_more: false,
      results: params.id === 'toggle-1' ? this.children : [],
    } as Awaited<ReturnType<MockNotionAPI['getBlocks']>>;
  }
}

async function convertToggle(summary: string): Promise<{
  cards: Note[];
  handler: BlockHandler;
}> {
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(
    exporter,
    new ChildStubApi([audioChild()]),
    new CardOption({})
  );
  const cards = await handler.getFlashcards(
    new ParserRules(),
    [toggle('toggle-1', summary)],
    [],
    undefined
  );
  return { cards, handler };
}

beforeEach(() => {
  setupTests();
  vi.clearAllMocks();
  stub.oversize = false;
  oversizeBytesSent.length = 0;
  mockedLookup.mockImplementation(async () => [
    { address: '13.224.0.1', family: 4 },
  ]);
});

describe('card identity under the media download limits', () => {
  test('an audio front within its limit keeps the file name it had before the limits', async () => {
    const { cards } = await convertToggle('');

    expect(cards).toHaveLength(1);
    expect(cards[0].name).toContain(
      `[sound:${getUniqueFileName(AUDIO_URL)}.mp3]`
    );
  });

  test('a card whose answer holds an audio file over 100 MB keeps its front and block id', async () => {
    const withinLimit = await convertToggle('Which murmur is this?');
    stub.oversize = true;

    const overLimit = await convertToggle('Which murmur is this?');

    expect(overLimit.cards).toHaveLength(1);
    expect(overLimit.cards[0].name).toBe(withinLimit.cards[0].name);
    expect(overLimit.cards[0].notionId).toBe(withinLimit.cards[0].notionId);
    expect(withinLimit.cards[0].back).toContain('[sound:');
    expect(overLimit.cards[0].back).not.toContain('[sound:');
    expect(overLimit.handler.oversizedAssetCount).toBe(1);
    await vi.waitFor(() => expect(oversizeBytesSent).toHaveLength(1));
    expect(oversizeBytesSent[0]).toBeGreaterThan(AUDIO_CAP_BYTES);
  });
});
