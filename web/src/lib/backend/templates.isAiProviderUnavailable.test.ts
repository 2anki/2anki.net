import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  aiGenerateNoteType,
  isAiProviderUnavailable,
  NoteTypeAiError,
} from './templates';

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    )
  );
}

async function thrownBy(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject');
}

describe('isAiProviderUnavailable', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is true for the 409 provider refusal', async () => {
    respondWith(409, {
      code: 'ai_provider_unavailable',
      message: 'Server text',
    });

    const error = await thrownBy(aiGenerateNoteType('vocabulary'));

    expect(error).toBeInstanceOf(NoteTypeAiError);
    expect(isAiProviderUnavailable(error)).toBe(true);
  });

  it.each([
    [402, { code: 'ai_credits_exhausted', message: 'Server text' }],
    [409, { code: 'other_conflict', message: 'Server text' }],
    [500, {}],
  ])('is false for a %i response with body %j', async (status, body) => {
    respondWith(status, body);

    const error = await thrownBy(aiGenerateNoteType('vocabulary'));

    expect(isAiProviderUnavailable(error)).toBe(false);
  });

  it('is false for an error that is not a NoteTypeAiError', () => {
    expect(isAiProviderUnavailable(new TypeError('Failed to fetch'))).toBe(
      false
    );
  });
});
