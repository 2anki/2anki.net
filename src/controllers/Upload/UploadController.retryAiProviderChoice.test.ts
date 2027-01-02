import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import multer from 'multer';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importActual) => ({
  ...(await importActual<typeof import('node:child_process')>()),
  spawn,
}));

import UploadController from './UploadController';
import type UploadService from '../../services/UploadService';
import type NotionService from '../../services/NotionService';
import {
  RetryPdfWithCredentialUseCase,
  type CardUsage,
} from '../../usecases/uploads/RetryPdfWithCredentialUseCase';
import ErrorHandler from '../../routes/middleware/ErrorHandler';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../../lib/claude/providers/AiProviderUnavailableError';
import { aiBudgetEdge, resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';

const OWNER = 4242;

const cardUsage: CardUsage = {
  getCardUsage: vi.fn(async () => ({
    cards_used: 0,
    month_started_at: new Date('2026-10-01T00:00:00Z'),
  })),
  incrementCardUsage: vi.fn(async () => 1),
} as unknown as CardUsage;

let server: http.Server;
let baseUrl: string;
let tempDir: string;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-ai-provider-'));
  const controller = new UploadController(
    {} as unknown as UploadService,
    {} as unknown as NotionService,
    undefined,
    undefined,
    undefined,
    undefined,
    { check: () => true },
    cardUsage
  );
  const app = express();
  app.post(
    '/api/upload/retry-with-credential',
    (_req, res, next) => {
      Object.assign(res.locals, {
        owner: OWNER,
        patreon: false,
        subscriber: true,
      });
      next();
    },
    multer({ dest: tempDir }).single('file'),
    (req, res) => controller.retryPdfWithCredential(req, res)
  );
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      ErrorHandler(res, req, err);
    }
  );
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetAiBudgetEdge();
  storedAiProviderChoices.clear();
  spawn.mockClear();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function retryLockedPdfWithClaudeCards(
  agreedAiProvider?: string,
  agreedField = 'ai-provider'
) {
  const form = new FormData();
  form.append('credential', 'secret');
  form.append('claude-ai-flashcards', 'true');
  form.append('image-quiz-html-to-anki', 'true');
  if (agreedAiProvider != null) form.append(agreedField, agreedAiProvider);
  form.append(
    'file',
    new Blob(['%PDF-1.4 locked'], { type: 'application/pdf' }),
    'Locked notes.pdf'
  );
  const response = await fetch(`${baseUrl}/api/upload/retry-with-credential`, {
    method: 'POST',
    body: form,
  });
  return { status: response.status, body: await response.json() };
}

describe('retrying a locked PDF for Claude cards from an account that picked an AI provider', () => {
  it('answers 409 with the provider code before reading the balance or opening the PDF', async () => {
    storedAiProviderChoices.set(OWNER, 'openai');

    const { status, body } = await retryLockedPdfWithClaudeCards('openai');

    expect(status).toBe(409);
    expect(body).toEqual({
      code: 'ai_provider_unavailable',
      message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
    });
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    { stored: 'openai', agreed: 'anthropic' },
    { stored: 'openai', agreed: undefined },
    { stored: null, agreed: 'openai' },
    { stored: null, agreed: 'nobody' },
    { stored: 'gemini', agreed: 'anthropic' },
    { stored: 'anthropic', agreed: 'gemini' },
    { stored: 'openai', agreed: 'gemini' },
    { stored: null, agreed: 'gemini' },
    { stored: 'mistral', agreed: 'anthropic' },
    { stored: 'anthropic', agreed: 'mistral' },
    { stored: 'openai', agreed: 'mistral' },
    { stored: 'gemini', agreed: 'mistral' },
    { stored: 'mistral', agreed: 'gemini' },
    { stored: null, agreed: 'mistral' },
  ])(
    'opens the PDF with no AI when $agreed was agreed and $stored is stored',
    async ({ stored, agreed }) => {
      if (stored != null) storedAiProviderChoices.set(OWNER, stored);
      const execute = vi
        .spyOn(RetryPdfWithCredentialUseCase.prototype, 'execute')
        .mockResolvedValue({ needsCredential: true, reason: 'wrong_password' });

      await retryLockedPdfWithClaudeCards(agreed);

      expect(execute.mock.calls[0][4]).toMatchObject({
        claudeAIFlashcards: false,
        imageQuizHtmlToAnki: false,
      });
    }
  );

  it('opens the PDF with no AI when the agreed company arrives as a nested field', async () => {
    const execute = vi
      .spyOn(RetryPdfWithCredentialUseCase.prototype, 'execute')
      .mockResolvedValue({ needsCredential: true, reason: 'wrong_password' });

    const { status } = await retryLockedPdfWithClaudeCards(
      'anthropic',
      'ai-provider[a]'
    );

    expect(status).not.toBe(500);
    expect(execute.mock.calls[0][4]).toMatchObject({
      claudeAIFlashcards: false,
      imageQuizHtmlToAnki: false,
    });
  });

  it.each([undefined, 'anthropic'])(
    'keeps the AI cards that were asked for when the company sent is %s',
    async (agreed) => {
      storedAiProviderChoices.set(OWNER, 'anthropic');
      const execute = vi
        .spyOn(RetryPdfWithCredentialUseCase.prototype, 'execute')
        .mockResolvedValue({ needsCredential: true, reason: 'wrong_password' });

      await retryLockedPdfWithClaudeCards(agreed);

      expect(execute.mock.calls[0][4]).toMatchObject({
        claudeAIFlashcards: true,
        imageQuizHtmlToAnki: true,
      });
    }
  );
});
