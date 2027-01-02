import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type express from 'express';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  AI_PROVIDER_UNAVAILABLE_MESSAGE,
  AiProviderUnavailableError,
} from '../../lib/claude/providers/AiProviderUnavailableError';
import {
  AI_PROVIDER_CHANGED_MESSAGE,
  AiProviderChangedError,
} from '../../lib/claude/providers/AiProviderChangedError';
import {
  AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
  AiProviderConsentRequiredError,
} from '../../lib/claude/providers/AiProviderConsentRequiredError';
import { sendErrorResponse } from '../../routes/middleware/ErrorHandler';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type UploadEntrypoint } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

interface RecordedResult {
  tool: string;
  success: boolean;
  errorCode?: string;
}

interface ToolCallResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const refuseWith =
  (error: Error): UploadEntrypoint =>
  (_req: express.Request, res: express.Response) => {
    sendErrorResponse(res, error);
  };

async function connect(refusal: Error = new AiProviderUnavailableError()) {
  const results: RecordedResult[] = [];
  const toolsService = new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    refuseWith(refusal),
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    {} as PhotoToFlashcardsUseCase,
    {
      getCardUsage: async () => ({ cards_used: 0, disposable_email: false }),
    } as unknown as UsersRepository,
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
    recordToolResult: (tool, success, errorCode) =>
      results.push({ tool, success, errorCode }),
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

describe('convert_to_deck when the owner picked an AI provider that is not offered', () => {
  it('answers with the refusal that points to the account page, coded ai_provider_unavailable', async () => {
    const { client, results } = await connect();

    const result = (await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: '# Notes\n\nSome text', filename: 'notes.md' },
    })) as ToolCallResult;

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: AI_PROVIDER_UNAVAILABLE_MESSAGE },
    ]);
    expect(result.content[0].text).toContain('account page');
    expect(result.structuredContent).toEqual({
      code: 'ai_provider_unavailable',
      message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
    });
    expect(results).toEqual([
      {
        tool: 'convert_to_deck',
        success: false,
        errorCode: 'ai_provider_unavailable',
      },
    ]);
  });

  it('tells the host to upload again when the account changed provider, coded ai_provider_changed', async () => {
    const { client } = await connect(new AiProviderChangedError());

    const result = (await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: '# Notes\n\nSome text', filename: 'notes.md' },
    })) as ToolCallResult;

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: AI_PROVIDER_CHANGED_MESSAGE }],
      structuredContent: {
        code: 'ai_provider_changed',
        message: AI_PROVIDER_CHANGED_MESSAGE,
      },
    });
  });

  it('tells the host the person has to agree first when a photo upload is refused, coded consent_required', async () => {
    const { client, results } = await connect(
      new AiProviderConsentRequiredError()
    );

    const result = (await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: '# Notes\n\nSome text', filename: 'notes.md' },
    })) as ToolCallResult;

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE }],
      structuredContent: {
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      },
    });
    expect(results).toEqual([
      {
        tool: 'convert_to_deck',
        success: false,
        errorCode: 'consent_required',
      },
    ]);
  });
});
