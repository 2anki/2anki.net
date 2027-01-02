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

import UploadController from './UploadController';
import type UploadService from '../../services/UploadService';
import type NotionService from '../../services/NotionService';
import type { CardUsage } from '../../usecases/uploads/RetryPdfWithCredentialUseCase';
import ErrorHandler from '../../routes/middleware/ErrorHandler';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../../lib/claude/providers/AiProviderUnavailableError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
  unconfirmedAccounts,
} from '../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../test/fakes/builtCardModelProviders';
import {
  REJECTED_400,
  captureProviderRequests,
} from '../../test/fakes/providerRequests';
import { buildTextPdf } from '../../test/fakes/textPdf';

const OWNER = 4242;

const notes = buildTextPdf(
  ['Photosynthesis', 'Respiration', 'Osmosis'].map((heading) => ({
    lines: [
      heading,
      ...[1, 2, 3, 4, 5].map(
        (line) =>
          `Sentence ${line} explains how the cell keeps its energy balance over the day.`
      ),
    ],
  }))
);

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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-ops-owner-'));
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
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  captureProviderRequests();
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-retry-ops-owner');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  onlyBuiltProviders('anthropic', 'openai');
  storedAiProviderChoices.set(OWNER, 'openai');
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function retryPdfWithClaudeCards() {
  const form = new FormData();
  form.append('credential', 'secret');
  form.append('claude-ai-flashcards', 'true');
  form.append('ai-provider', 'openai');
  form.append(
    'file',
    new Blob([new Uint8Array(notes)], { type: 'application/pdf' }),
    'notes.pdf'
  );
  const response = await fetch(`${baseUrl}/api/upload/retry-with-credential`, {
    method: 'POST',
    body: form,
  });
  return { status: response.status, body: await response.json() };
}

describe('retrying a PDF with its password on a built provider whose flag is off', () => {
  it('asks that provider and never Anthropic for the ops owner', async () => {
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);

    const { status } = await retryPdfWithClaudeCards();

    expect(status).toBe(500);
    expect([...new Set(fakeProviderCalls)]).toEqual(['openai.writeChunkCards']);
  });

  it('answers any other account 409 before any provider is called', async () => {
    storedAccountEmails.set(OWNER, 'learner@example.com');

    const { status, body } = await retryPdfWithClaudeCards();

    expect(status).toBe(409);
    expect(body).toEqual({
      code: 'ai_provider_unavailable',
      message: AI_PROVIDER_UNAVAILABLE_MESSAGE,
    });
    expect(fakeProviderCalls).toEqual([]);
  });

  it('asks OpenAI itself and never Anthropic for the ops owner', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    const requests = captureProviderRequests(REJECTED_400);

    await retryPdfWithClaudeCards();

    expect(requests.openai.requests).toHaveLength(1);
    expect(requests.openai.requests[0]).toMatchObject({ store: false });
    expect(requests.elsewhere).toEqual([]);
  });

  it('answers any other account 409 with nothing sent to OpenAI', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(OWNER, 'learner@example.com');
    const requests = captureProviderRequests();

    const { status } = await retryPdfWithClaudeCards();

    expect(status).toBe(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
  });

  it('answers the ops owner address while it is unconfirmed 409 with nothing sent to OpenAI', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(OWNER, OPS_OWNER_EMAIL);
    unconfirmedAccounts.add(OWNER);
    const requests = captureProviderRequests();

    const { status } = await retryPdfWithClaudeCards();

    expect(status).toBe(409);
    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
  });
});
