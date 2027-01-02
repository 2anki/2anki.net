import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type express from 'express';

const email = vi.hoisted(() => ({ sendOpsAlertEmail: vi.fn() }));

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => email,
}));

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

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { aiBudgetEdge, resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { track } from '../../services/events/track';
import {
  storedAccountEmails,
  storedAiProviderChoices,
} from '../../test/fakes/aiProviderChoices';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import { reservedCreditsFor } from '../../lib/claude/aiCredits/inflightReservations';
import {
  OUT_OF_CREDIT_429,
  createOpenAIEdge,
  type OpenAIEdge,
} from '../../test/fakes/openaiEdge';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import { __resetProviderOutOfCreditAlertsForTests } from '../../lib/claude/providers/providerOutOfCreditAlert';
import { sendErrorResponse } from '../../routes/middleware/ErrorHandler';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';

const USER = 49;
const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) Q</summary><p>A</p></details></li></ul>\n```';

let openai: OpenAIEdge;
const anthropicRequests: string[] = [];

async function routedFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.openai.com/')) return openai.fetch(url, init);
  anthropicRequests.push(url);
  return new Response('{}', { status: 500 });
}

function answer(err: Error): { status: number; body: unknown } {
  const res = {
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  sendErrorResponse(res as unknown as express.Response, err);
  return {
    status: res.status.mock.calls[0]?.[0] as number,
    body: res.json.mock.calls[0]?.[0],
  };
}

function usageRecorded() {
  return vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
}

function uploadZipOfQuizPhotos() {
  return getPackagesFromZip(
    zipSync(
      {
        'quiz-1.png': PNG_HEADER,
        'quiz-2.png': PNG_HEADER,
        'notes.md': strToU8('- What holds DNA?\n  - The nucleus\n'),
      },
      { level: 0 }
    ),
    true,
    new CardOption({
      'image-quiz-html-to-anki': 'true',
      'ai-provider': storedAiProviderChoices.get(USER) ?? 'anthropic',
    }),
    new Workspace(true, 'fs'),
    undefined,
    USER
  );
}

describe('a zip of image-quiz photos from an account that picked OpenAI with the OpenAI flag on', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-zip');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-zip');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_openai' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'openai');
    openai = createOpenAIEdge();
    openai.answers.push({ text: IMAGE_QUIZ_HTML }, { text: IMAGE_QUIZ_HTML });
    anthropicRequests.length = 0;
    __resetProviderOutOfCreditAlertsForTests();
    email.sendOpsAlertEmail.mockReset().mockResolvedValue(undefined);
    vi.mocked(track).mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('reads each photo through OpenAI, unstored, and never through Anthropic', async () => {
    await uploadZipOfQuizPhotos();

    expect(anthropicRequests).toEqual([]);
    expect(openai.requests).toHaveLength(2);
    expect(openai.requests.every((body) => body.store === false)).toBe(true);
  });

  it('records each photo read as openai against the uploader without charging or reading a balance', async () => {
    await uploadZipOfQuizPhotos();

    const recorded = vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
    expect(recorded).toHaveLength(2);
    for (const [, payload] of recorded) {
      expect(payload).toMatchObject({
        userId: USER,
        anonymousPassId: null,
        props: {
          surface: 'zip_image_quiz',
          provider: 'openai',
          billable: false,
        },
      });
    }
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('gives the photo read back when OpenAI refused it with an HTTP error before any stream', async () => {
    openai.answers.splice(0, openai.answers.length, {
      status: 400,
      error: {
        message: 'Invalid image.',
        type: 'invalid_request_error',
        code: null,
      },
    });

    await expect(uploadZipOfQuizPhotos()).rejects.toMatchObject({
      name: 'FileConversionError',
    });

    expect(openai.requests).toHaveLength(1);
    expect(anthropicRequests).toEqual([]);
    expect(zipPhotoReadEdge.reserved).toHaveLength(1);
    expect(zipPhotoReadEdge.released).toEqual(
      zipPhotoReadEdge.reserved.map((row) => row.id)
    );
    expect(reservedCreditsFor(USER)).toBe(0);
  });

  it('keeps the photo read counted when the OpenAI stream dropped after it began', async () => {
    openai.answers.splice(0, openai.answers.length, {
      text: '```html\n<ul>',
      endsAfterFirstDelta: 'connection_lost',
    });

    await expect(uploadZipOfQuizPhotos()).rejects.toMatchObject({
      name: 'FileConversionError',
    });

    expect(zipPhotoReadEdge.reserved).toHaveLength(1);
    expect(zipPhotoReadEdge.released).toEqual([]);
  });

  it('refuses the zip with the 409 when OpenAI runs out of credit on a photo, recording only the read that answered and none of it billable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    openai.answers.length = 0;
    openai.answers.push(
      { text: IMAGE_QUIZ_HTML },
      OUT_OF_CREDIT_429,
      OUT_OF_CREDIT_429
    );

    const outcome = await uploadZipOfQuizPhotos().then(
      () => null,
      (error: unknown) => error
    );

    expect(outcome).toBeInstanceOf(AiProviderUnavailableError);
    expect(answer(outcome as Error)).toEqual({
      status: 409,
      body: {
        code: 'ai_provider_unavailable',
        message:
          "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page.",
      },
    });
    expect(anthropicRequests).toEqual([]);
    const recorded = usageRecorded().filter(
      ([, payload]) => payload?.userId === USER
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0][1]).toMatchObject({
      props: { surface: 'zip_image_quiz', provider: 'openai', billable: false },
    });
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    expect(zipPhotoReadEdge.released).toEqual([
      zipPhotoReadEdge.reserved[1].id,
    ]);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(email.sendOpsAlertEmail).toHaveBeenCalledTimes(1);
  });
});

describe('a zip of image-quiz photos from the ops owner who picked OpenAI with the OpenAI flag off', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn(routedFetch));
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    resetZipPhotoReadEdge();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-zip');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-zip');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'openai');
    openai = createOpenAIEdge();
    openai.answers.push({ text: IMAGE_QUIZ_HTML }, { text: IMAGE_QUIZ_HTML });
    anthropicRequests.length = 0;
    vi.mocked(track).mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    storedAccountEmails.delete(USER);
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('reads each photo through OpenAI, reserved against the caps and recorded as openai against the owner', async () => {
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);

    await uploadZipOfQuizPhotos();

    expect(anthropicRequests).toEqual([]);
    expect(openai.requests).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
    const recorded = vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === 'ai_usage_recorded');
    expect(recorded).toHaveLength(2);
    for (const [, payload] of recorded) {
      expect(payload).toMatchObject({
        userId: USER,
        props: {
          surface: 'zip_image_quiz',
          provider: 'openai',
          billable: false,
        },
      });
    }
  });

  it('refuses any other account before a photo read is reserved', async () => {
    storedAccountEmails.set(USER, 'learner@example.com');

    await expect(uploadZipOfQuizPhotos()).rejects.toMatchObject({
      code: 'ai_provider_unavailable',
    });

    expect(openai.requests).toEqual([]);
    expect(anthropicRequests).toEqual([]);
    expect(zipPhotoReadEdge.reserved).toEqual([]);
  });
});
