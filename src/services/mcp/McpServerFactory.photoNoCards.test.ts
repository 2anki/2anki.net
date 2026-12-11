import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import {
  makeNoCardsGeneratedError,
  PhotoToFlashcardsUseCase,
} from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type UploadEntrypoint } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

const anthropicCreate = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: anthropicCreate };
  },
}));

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

interface RecordedResult {
  tool: string;
  success: boolean;
  errorCode?: string;
  props?: Record<string, unknown>;
}

function photoUseCaseUnderQuota(): PhotoToFlashcardsUseCase {
  const events = {
    countByNameForUser: async () => 0,
  } as unknown as IEventsRepository;
  return new PhotoToFlashcardsUseCase(events);
}

const answerOk: UploadEntrypoint = (_req, res) => {
  res.status(200);
};

function realToolsService(uploadEntry: UploadEntrypoint): McpToolsService {
  return new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    uploadEntry,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    photoUseCaseUnderQuota(),
    {} as UsersRepository,
    {
      holdForPlan: async () => null,
      hasWaitingHold: async () => false,
      holdPartForPlan: async () => null,
    },
    'https://mcp.test'
  );
}

async function connect(uploadEntry: UploadEntrypoint = answerOk) {
  const results: RecordedResult[] = [];
  const server = buildMcpServer({
    owner: '7',
    locals: {},
    toolsService: realToolsService(uploadEntry),
    recordToolCall: () => {},
    recordToolResult: (tool, success, errorCode, props) =>
      results.push({ tool, success, errorCode, props }),
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return { client, results };
}

type CallResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};

describe('photo_to_deck when the model makes no cards from a readable photo', () => {
  it.each([
    ['an empty array', '[]'],
    ['a deck with no cards', '[{"deck":"Notes","cards":[]}]'],
  ])(
    'tells the connector the photo was read when the model returns %s',
    async (_label, text) => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      anthropicCreate.mockResolvedValue({
        content: [{ type: 'text', text }],
        usage: { input_tokens: 100, output_tokens: 2 },
        stop_reason: 'end_turn',
        model: 'claude-sonnet-5',
      });
      const { client, results } = await connect();

      const result = (await client.callTool({
        name: 'photo_to_deck',
        arguments: { image: ONE_PIXEL_PNG_BASE64 },
      })) as CallResult;
      logSpy.mockRestore();

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.'
      );
      expect(results).toEqual([
        {
          tool: 'photo_to_deck',
          success: false,
          errorCode: 'photo_failed',
          props: { returned_as_error: true },
        },
      ]);
    }
  );

  it('keeps the unreadable message when the model reply cannot be parsed', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    anthropicCreate.mockResolvedValue({
      content: [{ type: 'text', text: '[{"deck":"Notes","cards":[{"q":' }],
      usage: { input_tokens: 100, output_tokens: 2 },
      stop_reason: 'end_turn',
      model: 'claude-sonnet-5',
    });
    const { client } = await connect();

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: ONE_PIXEL_PNG_BASE64 },
    })) as CallResult;
    logSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      "Couldn't read the cards from this photo. Try a clearer or less dense image."
    );
  });
});

describe('convert_to_deck when an image drop yields no cards', () => {
  it('passes the no_cards_generated code and message through as a tool error', async () => {
    const noCards = makeNoCardsGeneratedError();
    const { client, results } = await connect((_req, res) => {
      res.status(noCards.status).json({
        code: noCards.code,
        message: noCards.message,
      });
    });

    const result = (await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: 'not really a png', filename: 'screenshot.png' },
    })) as CallResult & { structuredContent?: Record<string, unknown> };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.'
    );
    expect(result.structuredContent).toMatchObject({
      code: 'no_cards_generated',
    });
    expect(results[0]).toMatchObject({
      tool: 'convert_to_deck',
      success: false,
      errorCode: 'no_cards_generated',
    });
  });
});
