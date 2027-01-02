import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Knex } from 'knex';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import { buildPhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../../lib/claude/providers/AiProviderUnavailableError';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import { freshPhotoTermsAccount } from '../../test/fakes/photoTermsAccount';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

const anthropicCreate = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: anthropicCreate };
  },
}));

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importActual) => ({
  ...(await importActual<typeof import('node:child_process')>()),
  spawn,
}));

const account = vi.hoisted(() => ({
  photosThisMonth: 0,
  disposableEmail: false,
  flagReadFails: false,
  boughtCredits: 0,
  creditsSpent: 0,
  creditReadFails: false,
  ankifyComp: false,
  boughtCreditReads: 0,
  creditReadUserIds: [] as number[],
}));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return { countByNameForUser: async () => account.photosThisMonth };
  }),
}));

vi.mock('../../data_layer/UsersRepository', async () => {
  const fakes = await import('../../test/fakes/photoTermsAccount');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { getCardUsage: async () => fakes.readCardUsage(account) };
    }),
  };
});

vi.mock('../../data_layer/createAiCreditReaders', async () => {
  const fakes = await import('../../test/fakes/photoTermsAccount');
  return { createAiCreditReaders: () => fakes.fakeCreditReaders(account) };
});

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const PNG_HEADER_1568_SQUARE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAABiAAAAYgCAQAAABSFk0GAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const CARDS_REPLY = `[{"deck":"Cells","cards":[{"q":"What powers the cell?","a":"ATP"}]}]`;

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function connect() {
  const toolsService = new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    () => undefined,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    buildPhotoToFlashcardsUseCase({} as Knex),
    {} as UsersRepository,
    {
      holdForPlan: async () => null,
      hasWaitingHold: async () => false,
      holdPartForPlan: async () => null,
    },
    'https://mcp.test'
  );
  const server = buildMcpServer({
    owner: '7',
    locals: {},
    toolsService,
    recordToolCall: () => {},
    recordToolResult: () => {},
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

function crashingDeckBuilder() {
  return {
    stdout: { on: (_e: string, cb: (d: string) => void) => cb('') },
    stderr: {
      on: (_e: string, cb: (d: string) => void) =>
        cb('Traceback (most recent call last):\nKeyError: cards'),
    },
    on: (event: string, cb: (code: number) => void) => {
      if (event === 'close') setTimeout(() => cb(1), 0);
    },
  };
}

describe('photo_to_deck refusal copy on MCP', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(account, freshPhotoTermsAccount());
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers a photo over the vision ceiling with the two-sentence message', async () => {
    const client = await connect();

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: PNG_HEADER_1568_SQUARE_BASE64 },
    })) as CallResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Photo is too large. Try a smaller or lower-resolution image.'
    );
    expect(anthropicCreate).not.toHaveBeenCalled();
  });

  it('answers an owner whose picked AI provider is not offered with the account-page message and calls no model', async () => {
    storedAiProviderChoices.set(7, 'openai');
    const client = await connect();

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: ONE_PIXEL_PNG_BASE64 },
    })) as CallResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(AI_PROVIDER_UNAVAILABLE_MESSAGE);
    expect(result.content[0].text).toContain(
      'Pick another one on your account page'
    );
    expect(anthropicCreate).not.toHaveBeenCalled();
  });

  it.each([null, 'anthropic'])(
    'returns cards from Anthropic with no agreement asked for an owner on %s',
    async (stored) => {
      if (stored == null) storedAiProviderChoices.delete(7);
      else storedAiProviderChoices.set(7, stored);
      anthropicCreate.mockResolvedValue({
        content: [{ type: 'text', text: CARDS_REPLY }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
      const client = await connect();

      const result = (await client.callTool({
        name: 'photo_to_deck',
        arguments: { image: ONE_PIXEL_PNG_BASE64 },
      })) as CallResult;

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ count: 1 });
      expect(anthropicCreate).toHaveBeenCalledTimes(1);
    }
  );

  it('returns cards for review without running the deck builder, so its crash text never reaches the host', async () => {
    anthropicCreate.mockResolvedValue({
      content: [{ type: 'text', text: CARDS_REPLY }],
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    spawn.mockReturnValue(crashingDeckBuilder());
    const client = await connect();

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: ONE_PIXEL_PNG_BASE64 },
    })) as CallResult;

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      cards: [{ front: 'What powers the cell?', back: 'ATP' }],
      count: 1,
    });
    expect(spawn).not.toHaveBeenCalled();
  });
});
