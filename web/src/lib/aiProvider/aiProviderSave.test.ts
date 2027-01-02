// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get2ankiApi } from '../backend/get2ankiApi';
import * as userLocals from '../backend/getUserLocals';
import {
  aiProviderSaveSettled,
  aiProviderSaving,
  saveAiProvider,
} from './aiProviderSave';

const session = {
  offered: ['anthropic' as const, 'openai' as const],
  chosen: null,
};

describe('waiting for a company to be saved', () => {
  let answer: (result: 'saved') => void;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.setItem('claude-ai-flashcards', 'true');
    vi.spyOn(get2ankiApi(), 'setAiProvider').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('stops waiting for a save that never answers and turns upload AI off', async () => {
    const saving = saveAiProvider(new QueryClient(), session, 'openai');
    const done = vi.fn();
    const waiting = aiProviderSaveSettled().then(done);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(done).not.toHaveBeenCalled();
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('true');

    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');

    answer('saved');
    await saving;
  });

  it('stops counting a save that never answers, so a later choice is sent at once', async () => {
    const saving = saveAiProvider(new QueryClient(), session, 'openai');
    await vi.advanceTimersByTimeAsync(14_999);
    expect(aiProviderSaving()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(await saving).toEqual({ state: 'failed_ai_off' });
    expect(aiProviderSaving()).toBe(false);
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');

    localStorage.setItem('claude-ai-flashcards', 'true');
    await aiProviderSaveSettled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('true');
  });

  it('turns AI off again when a save answers after it stopped counting', async () => {
    const client = new QueryClient();
    client.setQueryData(['userLocals'], {
      user: { id: 1 },
      aiProviders: session,
    });
    const saving = saveAiProvider(client, session, 'openai');
    await vi.advanceTimersByTimeAsync(15_000);
    await saving;
    localStorage.setItem('claude-ai-flashcards', 'true');

    answer('saved');
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    expect(client.getQueryData(['userLocals'])).toMatchObject({
      aiProviders: { chosen: 'openai' },
    });
  });

  it('keeps sends held until every running save has answered', async () => {
    const client = new QueryClient();
    const first = saveAiProvider(client, session, 'openai');
    const answerFirst = answer;
    const second = saveAiProvider(client, session, 'openai');
    const answerSecond = answer;
    const done = vi.fn();
    const waiting = aiProviderSaveSettled().then(done);

    answerSecond('saved');
    await second;
    await vi.advanceTimersByTimeAsync(0);
    expect(aiProviderSaving()).toBe(true);
    expect(done).not.toHaveBeenCalled();

    answerFirst('saved');
    expect(await first).toEqual({ state: 'superseded' });
    await waiting;
    expect(aiProviderSaving()).toBe(false);
  });

  it('turns upload AI off when the account read after a lost answer is another person', async () => {
    const client = new QueryClient();
    client.setQueryData(['userLocals'], {
      user: { id: 1 },
      aiProviders: session,
    });
    vi.spyOn(get2ankiApi(), 'setAiProvider').mockRejectedValue(
      new TypeError('offline')
    );
    vi.spyOn(userLocals, 'getUserLocals').mockResolvedValue({
      user: { id: 2 },
      aiProviders: { ...session, chosen: 'openai' },
    } as Awaited<ReturnType<typeof userLocals.getUserLocals>>);

    expect(await saveAiProvider(client, session, 'openai')).toEqual({
      state: 'failed_ai_off',
    });
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    expect(client.getQueryData(['userLocals'])).toMatchObject({
      user: { id: 1 },
      aiProviders: { chosen: null },
    });
  });
});
