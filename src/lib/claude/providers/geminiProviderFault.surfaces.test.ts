import { vi } from 'vitest';
import type express from 'express';
import type Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => ({ sendOpsAlertEmail: vi.fn() }),
}));

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../../data_layer/createAiCreditReaders', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { resetAiSpendClaims } from '../aiSpendGuard';
import { resetInflightReservations } from '../aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import {
  createGeminiEdge,
  type FakeGeminiAnswer,
  type GeminiEdge,
} from '../../../test/fakes/geminiEdge';
import { sendErrorResponse } from '../../../routes/middleware/ErrorHandler';
import ChatController from '../../../controllers/ChatController';
import TagCardsController from '../../../controllers/TagCardsController';
import TemplatesController from '../../../controllers/TemplatesController';
import type TemplatesService from '../../../services/TemplatesService';
import { ChatUseCase } from '../../../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../../../usecases/chat/TagCardsUseCase';
import { AINoteTypeUseCase } from '../../../usecases/ai/AINoteTypeUseCase';
import { PhotoToFlashcardsUseCase } from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { InMemoryChatMessagesRepository } from '../../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../../data_layer/ConversationsRepository';
import type UsersRepository from '../../../data_layer/UsersRepository';
import type ApkgPreviewService from '../../../services/ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../../../services/DownloadService';
import type StorageHandler from '../../storage/StorageHandler';
import type { DeckPersistence } from '../../../services/mcp/McpDeckPersistence';
import { buildMcpServer } from '../../../services/mcp/McpServerFactory';
import {
  McpToolsService,
  type UploadEntrypoint,
} from '../../../services/mcp/McpToolsService';
import { __resetProviderOutOfCreditAlertsForTests } from './providerOutOfCreditAlert';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const USER = 48;
const FAKE_ORG = 'projects/000000000000-fakegeminiproject';
const UPSTREAM_TEXT = `Rate limit reached for gemini-3.8-flash in ${FAKE_ORG} on generate_content_requests.`;
const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const unusedAnthropic = {} as Anthropic;

let gemini: GeminiEdge;

interface ClientVisible {
  status: number | undefined;
  body: unknown;
}

function everyCallAnswers(status: number, reason: string) {
  const answer: FakeGeminiAnswer = {
    status,
    error: { code: status, message: UPSTREAM_TEXT, status: reason },
  };
  gemini.answers.push(...Array.from({ length: 40 }, () => answer));
}

function jsonResponse(locals: Record<string, unknown>) {
  return {
    locals,
    headersSent: false,
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
  };
}

function answer(err: Error): ClientVisible {
  const res = jsonResponse({});
  sendErrorResponse(res as unknown as express.Response, err);
  return {
    status: res.status.mock.calls[0]?.[0] as number,
    body: res.json.mock.calls[0]?.[0],
  };
}

async function settledWhileRunningTimers<T>(pending: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = pending.finally(() => {
    settled = true;
  });
  while (!settled) {
    await vi.runAllTimersAsync();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return tracked;
}

async function controllerAnswer(
  handle: (res: express.Response) => Promise<void>
): Promise<ClientVisible> {
  const res = jsonResponse({
    owner: USER,
    subscriber: true,
    chat_consent_at: new Date('2026-12-01T00:00:00Z'),
    ai_provider: 'gemini',
  });
  const thrown = await settledWhileRunningTimers(
    handle(res as unknown as express.Response).then(
      () => null,
      (error: unknown) => error
    )
  );
  if (thrown instanceof Error) return answer(thrown);
  return {
    status: res.status.mock.calls[0]?.[0] as number | undefined,
    body: res.json.mock.calls[0]?.[0],
  };
}

async function chatStream(): Promise<string> {
  const written: string[] = [];
  const res = {
    locals: {
      owner: USER,
      subscriber: true,
      chat_consent_at: new Date('2026-12-01T00:00:00Z'),
      ai_provider: 'gemini',
    },
    headersSent: false,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => {
      written.push(chunk);
      return true;
    }),
    end: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const controller = new ChatController(
    new ChatUseCase(
      new InMemoryChatMessagesRepository(),
      new InMemoryConversationsRepository(),
      unusedAnthropic
    )
  );
  await settledWhileRunningTimers(
    controller.sendMessage(
      {
        body: { content: 'Make cards about the heart' },
        files: [],
      } as unknown as express.Request,
      res as unknown as express.Response
    )
  );
  return [
    ...written,
    ...res.json.mock.calls.map((call) => JSON.stringify(call)),
  ].join('');
}

function tagAnswer(): Promise<ClientVisible> {
  const controller = new TagCardsController(
    new TagCardsUseCase(unusedAnthropic)
  );
  return controllerAnswer((res) =>
    controller.tag(
      {
        body: {
          cards: [{ front: 'How many chambers has the heart?', back: 'Four' }],
        },
      } as express.Request,
      res
    )
  );
}

function noteTypeAnswer(): Promise<ClientVisible> {
  const controller = new TemplatesController(
    {} as TemplatesService,
    new AINoteTypeUseCase()
  );
  return controllerAnswer((res) =>
    controller.aiGenerate(
      { body: { prompt: 'A vocabulary card' } } as express.Request,
      res
    )
  );
}

interface ToolCallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

const uploadUnused: UploadEntrypoint = (_req, res) => {
  res.status(200);
};

async function mcpPhotoResult(): Promise<ToolCallResult> {
  const toolsService = new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    uploadUnused,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    new PhotoToFlashcardsUseCase(),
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
    locals: {
      subscriber: true,
      ai_provider: 'gemini',
      chat_consent_at: new Date('2026-12-01T00:00:00Z'),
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
  return (await settledWhileRunningTimers(
    client.callTool({
      name: 'photo_to_deck',
      arguments: { image: ONE_PIXEL_PNG_BASE64 },
    })
  )) as ToolCallResult;
}

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) =>
      gemini.fetch(input, init)
    )
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  gemini = createGeminiEdge();
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
  __resetProviderOutOfCreditAlertsForTests();
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-fault');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_gemini' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
  storedAiProviderChoices.set(USER, 'gemini');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const faults = [
  { status: 429, reason: 'RESOURCE_EXHAUSTED' },
  { status: 400, reason: 'INVALID_ARGUMENT' },
];

describe.each(faults)(
  'Gemini answering $status $reason on every call',
  ({ status, reason }) => {
    beforeEach(() => {
      everyCallAnswers(status, reason);
    });

    it('chat streams an error event without the upstream text', async () => {
      const stream = await chatStream();

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(stream).toContain('event: error');
      expect(stream).not.toContain(FAKE_ORG);
      expect(stream).not.toContain('Rate limit reached');
    });

    it('chat tagging answers without the upstream text', async () => {
      const reply = await tagAnswer();

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(JSON.stringify(reply.body)).not.toContain(FAKE_ORG);
      expect(JSON.stringify(reply.body)).not.toContain('Rate limit reached');
    });

    it('an AI note type answers without the upstream text', async () => {
      const reply = await noteTypeAnswer();

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(reply.body)).not.toContain(FAKE_ORG);
      expect(JSON.stringify(reply.body)).not.toContain('Rate limit reached');
    });

    it('the MCP photo_to_deck tool result carries no upstream text', async () => {
      const result = await mcpPhotoResult();

      expect(gemini.requests.length).toBeGreaterThan(0);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).not.toContain(FAKE_ORG);
      expect(result.content[0].text).not.toContain('Rate limit reached');
    });
  }
);
