import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';
import Anthropic from '@anthropic-ai/sdk';

import { ZipHandler } from './zip';
import { ZipPhotoReadAllowance } from './zipPhotoReadAllowance';
import CardOption from '../parser/Settings';
import { resetAiSpendClaims } from '../claude/aiSpendGuard';
import { resetInflightReservations } from '../claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';

const sdk = vi.hoisted(() => ({ finalMessage: vi.fn() }));

vi.mock('../claude/ClaudeService', async (importActual) => ({
  ...(await importActual<typeof import('../claude/ClaudeService')>()),
  getAnthropicClient: () => ({
    messages: {
      stream: () => ({
        on() {
          return this;
        },
        finalMessage: sdk.finalMessage,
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

interface Reservations {
  held: number;
  givenBack: number;
}

function photoReadsWatching(reservations: Reservations): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(
    { userId: null, anonymousPassId: null },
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
  return handler
    .build(
      zipSync({ 'photo.png': strToU8('png bytes') }),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      fs.mkdtempSync(path.join(os.tmpdir(), 'zip-photo-give-back-'))
    )
    .then(
      () => null,
      (error: unknown) => error
    );
}

const answered = (stopReason: string, text = 'x\n<ul></ul>\ny') => ({
  content: [{ type: 'text', text }],
  stop_reason: stopReason,
  model: 'claude-test',
  usage: { input_tokens: 1200, output_tokens: 32768 },
});

beforeEach(() => {
  sdk.finalMessage.mockReset();
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

describe('ZipHandler photo read reservation after a failed read', () => {
  it('keeps the reservation when the model stopped at max_tokens', async () => {
    sdk.finalMessage.mockResolvedValue(answered('max_tokens'));
    const reservations = { held: 0, givenBack: 0 };

    const error = await readOnePhoto(reservations);

    expect(error).toMatchObject({ name: 'FileConversionError' });
    expect(reservations).toEqual({ held: 1, givenBack: 0 });
  });

  it('keeps the reservation when the model refused with nothing written', async () => {
    sdk.finalMessage.mockResolvedValue(answered('refusal', ''));
    const reservations = { held: 0, givenBack: 0 };

    const error = await readOnePhoto(reservations);

    expect(error).toMatchObject({ name: 'ClaudeRefusalError' });
    expect(reservations).toEqual({ held: 1, givenBack: 0 });
  });

  it('keeps the reservation when the answer could not be read after it arrived', async () => {
    sdk.finalMessage.mockResolvedValue({
      stop_reason: 'end_turn',
      usage: { input_tokens: 1200, output_tokens: 900 },
    });
    const reservations = { held: 0, givenBack: 0 };

    const error = await readOnePhoto(reservations);

    expect(error).toMatchObject({ name: 'FileConversionError' });
    expect(reservations).toEqual({ held: 1, givenBack: 0 });
  });

  it.each([
    [400, 'invalid_request_error'],
    [429, 'rate_limit_error'],
    [529, 'overloaded_error'],
  ])(
    'gives the reservation back when the API answered %i before any stream event',
    async (status, type) => {
      sdk.finalMessage.mockRejectedValue(
        Anthropic.APIError.generate(
          status,
          { error: { type } },
          'refused',
          new Headers()
        )
      );
      const reservations = { held: 0, givenBack: 0 };

      const error = await readOnePhoto(reservations);

      expect(error).toMatchObject({ name: 'FileConversionError' });
      expect(reservations).toEqual({ held: 0, givenBack: 1 });
    }
  );

  it.each([
    [
      'an error event arrived mid-stream',
      () =>
        new Anthropic.APIError(
          undefined,
          { type: 'error', error: { type: 'overloaded_error' } },
          'Overloaded',
          new Headers()
        ),
    ],
    [
      'the SDK raised a bare error',
      () => new Anthropic.AnthropicError('socket closed mid-answer'),
    ],
    [
      'the connection dropped',
      () => new Anthropic.APIConnectionError({ message: 'Connection error.' }),
    ],
    ['the request was aborted', () => new Anthropic.APIUserAbortError()],
  ])('keeps the reservation when %s', async (_case, failure) => {
    sdk.finalMessage.mockRejectedValue(failure());
    const reservations = { held: 0, givenBack: 0 };

    const error = await readOnePhoto(reservations);

    expect(error).toMatchObject({ name: 'FileConversionError' });
    expect(reservations).toEqual({ held: 1, givenBack: 0 });
  });

  it('keeps the reservation when an unknown error hides whether the model answered', async () => {
    sdk.finalMessage.mockRejectedValue(new Error('socket closed mid-answer'));
    const reservations = { held: 0, givenBack: 0 };

    const error = await readOnePhoto(reservations);

    expect(error).toMatchObject({ name: 'FileConversionError' });
    expect(reservations).toEqual({ held: 1, givenBack: 0 });
  });
});
