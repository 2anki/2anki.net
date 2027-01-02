// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get2ankiApi } from '../backend/get2ankiApi';
import { resetSessionAiProviderForTests } from '../data_layer/aiConsent';
import { saveAiProvider } from './aiProviderSave';
import type { AiProvidersSession } from './aiProviders';

const session: AiProvidersSession = {
  offered: ['anthropic', 'openai'],
  chosen: null,
};

describe('a company save that answers after a later one was confirmed', () => {
  let answers: Array<(result: 'saved') => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    resetSessionAiProviderForTests();
    answers = [];
    vi.spyOn(get2ankiApi(), 'setAiProvider').mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    resetSessionAiProviderForTests();
  });

  it('keeps the later company and turns upload AI off', async () => {
    const client = new QueryClient();
    client.setQueryData(['userLocals'], {
      user: { id: 1 },
      aiProviders: session,
    });
    const chosen = () =>
      client.getQueryData<{ aiProviders: AiProvidersSession }>(['userLocals'])
        ?.aiProviders.chosen;

    const first = saveAiProvider(client, session, 'openai');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await first).toEqual({ state: 'failed_ai_off' });

    const second = saveAiProvider(client, session, 'anthropic');
    answers[1]('saved');
    expect(await second).toEqual({ state: 'saved', provider: 'anthropic' });
    expect(chosen()).toBe('anthropic');

    localStorage.setItem('claude-ai-flashcards', 'true');
    answers[0]('saved');
    await vi.advanceTimersByTimeAsync(0);

    expect(chosen()).toBe('anthropic');
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
  });
});
