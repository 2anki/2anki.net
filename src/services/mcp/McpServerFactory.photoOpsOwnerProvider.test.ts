import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Knex } from 'knex';
import { vi } from 'vitest';

vi.mock('../events/track', () => ({ track: vi.fn() }));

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

import type UsersRepository from '../../data_layer/UsersRepository';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../../lib/claude/providers/AiProviderUnavailableError';
import { AI_PROVIDER_CONSENT_REQUIRED_MESSAGE } from '../../lib/claude/providers/AiProviderConsentRequiredError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import type StorageHandler from '../../lib/storage/StorageHandler';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
  unconfirmedAccounts,
} from '../../test/fakes/aiProviderChoices';
import { freshPhotoTermsAccount } from '../../test/fakes/photoTermsAccount';
import { captureProviderRequests } from '../../test/fakes/providerRequests';
import { buildPhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService } from './McpToolsService';

const USER = 7;
const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const CARDS_REPLY = `[{"deck":"Cells","cards":[{"q":"What powers the cell?","a":"ATP"}]}]`;

const AGREED_TO_OPENAI = {
  ai_provider: 'openai',
  chat_consent_at: new Date('2026-12-20T10:00:00Z'),
};

async function callPhotoToDeck(
  locals: Record<string, unknown> = AGREED_TO_OPENAI
) {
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
    owner: String(USER),
    locals,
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
  return client.callTool({
    name: 'photo_to_deck',
    arguments: { image: ONE_PIXEL_PNG_BASE64 },
  });
}

describe('photo_to_deck on MCP with a provider whose flag is off', () => {
  beforeEach(() => {
    resetAiBudgetEdge();
    Object.assign(account, freshPhotoTermsAccount());
    for (const method of ['info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    storedAiProviderChoices.set(USER, 'openai');
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { agreed: 'nothing', locals: {} },
    {
      agreed: 'Anthropic',
      locals: { ai_provider: 'anthropic', chat_consent_at: new Date() },
    },
    {
      agreed: 'OpenAI before switching away',
      locals: { ai_provider: 'openai', chat_consent_at: null },
    },
  ])(
    'asks the host to agree first and calls no model when the owner agreed to $agreed',
    async ({ locals }) => {
      const requests = captureProviderRequests({ text: CARDS_REPLY });

      const result = await callPhotoToDeck(locals);

      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([
        { type: 'text', text: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE },
      ]);
      expect(result.structuredContent).toEqual({
        code: 'photo_failed',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
        status: 'not_created',
        reason: 'consent_required',
      });
      expect(requests.openai.requests).toEqual([]);
      expect(requests.elsewhere).toEqual([]);
    }
  );

  it('asks that provider for the confirmed ops owner', async () => {
    const requests = captureProviderRequests({ text: CARDS_REPLY });

    const result = await callPhotoToDeck();

    expect(result.structuredContent).toMatchObject({
      cards: [{ front: 'What powers the cell?', back: 'ATP' }],
      count: 1,
    });
    expect(requests.openai.requests).toHaveLength(1);
    expect(requests.elsewhere).toEqual([]);
  });

  it('refuses the ops owner address while it is unconfirmed and calls no model', async () => {
    unconfirmedAccounts.add(USER);
    const requests = captureProviderRequests({ text: CARDS_REPLY });

    const result = await callPhotoToDeck();

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: AI_PROVIDER_UNAVAILABLE_MESSAGE }],
    });
    expect(requests.openai.requests).toEqual([]);
    expect(requests.elsewhere).toEqual([]);
  });
});
