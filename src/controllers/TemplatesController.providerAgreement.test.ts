import { vi } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../services/events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import TemplatesController from './TemplatesController';
import { AINoteTypeUseCase } from '../usecases/ai/AINoteTypeUseCase';
import {
  AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
  AiProviderConsentRequiredError,
} from '../lib/claude/providers/AiProviderConsentRequiredError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
} from '../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../test/fakes/builtCardModelProviders';

const USER = 81;
const AGREED_AT = new Date('2026-12-20T10:00:00Z');
const STARTER = {
  name: 'Clean Basic',
  description: 'A minimal note type',
  baseType: 'basic',
  noteType: {
    name: 'Clean Basic',
    type: 0,
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }],
    flds: [
      { name: 'Front', ord: 0 },
      { name: 'Back', ord: 1 },
    ],
    css: '.card { color: black; }',
  },
  previewData: { Front: 'Q', Back: 'A' },
};

type NoteTypeAction = 'generate' | 'modify';

async function askForNoteType(
  action: NoteTypeAction,
  locals: Record<string, unknown>
) {
  const controller = new TemplatesController(
    {} as never,
    new AINoteTypeUseCase()
  );
  const res = {
    locals: { owner: USER, subscriber: true, ...locals },
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const response = res as unknown as Response;
  if (action === 'generate') {
    await controller.aiGenerate(
      { body: { prompt: 'A vocabulary card' } } as Request,
      response
    );
  } else {
    await controller.aiModify(
      {
        body: { starter: STARTER, instruction: 'darker', history: [] },
      } as Request,
      response
    );
  }
  return res;
}

const ACTIONS: NoteTypeAction[] = ['generate', 'modify'];

beforeEach(() => {
  resetAiBudgetEdge();
  for (const method of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  onlyBuiltProviders('anthropic', 'openai');
  storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
});

afterEach(() => {
  restoreBuiltProviders();
  storedAiProviderChoices.delete(USER);
  storedAccountEmails.delete(USER);
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('AI note types for an account on another AI company', () => {
  it.each(
    ACTIONS.flatMap((action) =>
      [
        {},
        { ai_provider: 'anthropic', chat_consent_at: AGREED_AT },
        { ai_provider: 'openai', chat_consent_at: null },
      ].map((agreement) => ({ action, agreement }))
    )
  )(
    'refuses to $action with consent_required before any model call or credit read when $agreement was agreed',
    async ({ action, agreement }) => {
      storedAiProviderChoices.set(USER, 'openai');

      const refusal = await askForNoteType(action, agreement).catch(
        (error: unknown) => error
      );

      expect(refusal).toBeInstanceOf(AiProviderConsentRequiredError);
      expect(refusal).toMatchObject({
        status: 409,
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(fakeProviderCalls).toEqual([]);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it.each(ACTIONS)(
    'asks OpenAI to %s once the person agreed to it',
    async (action) => {
      storedAiProviderChoices.set(USER, 'openai');

      await askForNoteType(action, {
        ai_provider: 'openai',
        chat_consent_at: AGREED_AT,
      });

      expect(fakeProviderCalls).toEqual(['openai.designNoteType']);
    }
  );
});

describe('AI note types for an account on Anthropic', () => {
  it.each(
    ACTIONS.flatMap((action) =>
      [null, 'anthropic'].flatMap((stored) =>
        [{}, { ai_provider: 'anthropic', chat_consent_at: AGREED_AT }].map(
          (agreement) => ({ action, stored, agreement })
        )
      )
    )
  )(
    'asks Anthropic to $action with no agreement asked when $stored is stored and $agreement was agreed',
    async ({ action, stored, agreement }) => {
      if (stored != null) storedAiProviderChoices.set(USER, stored);

      const res = await askForNoteType(action, agreement);

      expect(fakeProviderCalls).toEqual(['anthropic.designNoteType']);
      expect(res.status).not.toHaveBeenCalledWith(409);
    }
  );
});
