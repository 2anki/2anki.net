import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';
import OpenAI from 'openai';

import { ZipHandler } from './zip';
import { ZipPhotoReadAllowance } from './zipPhotoReadAllowance';
import CardOption from '../parser/Settings';
import { resetAiSpendClaims } from '../claude/aiSpendGuard';
import { resetInflightReservations } from '../claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../test/fakes/aiProviderChoices';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../featureFlags/getFeatureFlag';

const sdk = vi.hoisted(() => ({ finalResponse: vi.fn() }));

vi.mock('../claude/providers/openaiClient', () => ({
  getOpenAIClient: () => ({
    responses: {
      stream: () => ({
        on() {
          return this;
        },
        finalResponse: sdk.finalResponse,
      }),
    },
  }),
}));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../claude/providers/providerOutOfCreditAlert', () => ({
  alertProviderOutOfCredit: async () => undefined,
}));

const USER = 53;

interface Reservations {
  held: number;
  givenBack: number;
}

function photoReadsWatching(reservations: Reservations): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(
    { userId: USER, anonymousPassId: null },
    async () => {
      reservations.held += 1;
      return {
        leftThisMonth: 10,
        release: async () => {
          reservations.held -= 1;
          reservations.givenBack += 1;
        },
      };
    },
    { perZip: 10, perMonth: 10 }
  );
}

async function readOnePhoto(reservations: Reservations): Promise<unknown> {
  const handler = new ZipHandler(
    { anonymous: true },
    photoReadsWatching(reservations),
    10
  );
  const outcome = handler
    .build(
      zipSync({ 'photo.png': strToU8('png bytes') }),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      fs.mkdtempSync(
        path.join(os.tmpdir(), 'zip-photo-give-back-openai-retry-')
      )
    )
    .then(
      () => null,
      (error: unknown) => error
    );
  await vi.advanceTimersByTimeAsync(10_000);
  return outcome;
}

function httpError(status: number, type: string, code: string | null) {
  return OpenAI.APIError.generate(
    status,
    { error: { message: 'refused', type, code } },
    undefined,
    new Headers()
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  sdk.finalResponse.mockReset();
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-zip-give-back');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(key === 'ai_provider_openai' ? true : null),
      set: () => Promise.resolve(null),
    },
  });
  storedAiProviderChoices.set(USER, 'openai');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('ZipHandler photo read reservation after OpenAI refused every retry', () => {
  it('gives the reservation back when a 500 was retried and the retry got a 429 out of credit', async () => {
    sdk.finalResponse
      .mockRejectedValueOnce(httpError(500, 'server_error', null))
      .mockImplementation(() =>
        Promise.reject(
          httpError(429, 'insufficient_quota', 'insufficient_quota')
        )
      );
    const reservations = { held: 0, givenBack: 0 };

    await readOnePhoto(reservations);

    expect(sdk.finalResponse).toHaveBeenCalledTimes(2);
    expect(reservations).toEqual({ held: 0, givenBack: 1 });
  });
});
