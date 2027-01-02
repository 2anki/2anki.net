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
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  createMistralEdge,
  type MistralEdge,
} from '../../test/fakes/mistralEdge';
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

const OWNER = 7;

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const CARDS_REPLY = `[{"deck":"Cells","cards":[{"q":"What powers the cell?","a":"ATP"}]}]`;

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

let mistral: MistralEdge;

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function callPhotoToDeck(): Promise<CallResult> {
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
    owner: String(OWNER),
    locals: {
      ai_provider: 'mistral',
      chat_consent_at: new Date('2026-12-20T10:00:00Z'),
    },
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
  return (await client.callTool({
    name: 'photo_to_deck',
    arguments: { image: ONE_PIXEL_PNG_BASE64 },
  })) as CallResult;
}

describe('photo_to_deck on MCP for an owner who stored Mistral', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(account, freshPhotoTermsAccount());
    mistral = createMistralEdge();
    mistral.answers.push({ text: CARDS_REPLY }, { text: CARDS_REPLY });
    vi.stubGlobal('fetch', vi.fn(mistral.fetch));
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test-mcp');
    storedAiProviderChoices.set(OWNER, 'mistral');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('refuses with the account-page message while the Mistral flag is off, and calls no model', async () => {
    flagsOn();

    const result = await callPhotoToDeck();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(AI_PROVIDER_UNAVAILABLE_MESSAGE);
    expect(mistral.requests).toEqual([]);
    expect(anthropicCreate).not.toHaveBeenCalled();
  });

  it('writes through Mistral once the flag is on, so the refusal above is the flag', async () => {
    flagsOn('ai_provider_mistral');

    const result = await callPhotoToDeck();

    expect(result.isError).toBeUndefined();
    expect(mistral.urls.length).toBeGreaterThan(0);
    expect(
      mistral.urls.every((url) => url.startsWith('https://api.mistral.ai/'))
    ).toBe(true);
    expect(anthropicCreate).not.toHaveBeenCalled();
  });
});
