import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import useJobs from './useJobs';
import Backend from '../../../lib/backend';
import { UserNotice } from '../../../lib/errors/UserNotice';
import i18n, { SUPPORTED_LANGUAGES } from '../../../lib/i18n';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type JobResponse from '@server/types/JobResponse';

vi.mock('../../../lib/analytics/track', () => ({ track: vi.fn() }));

function makeMockBackend(): Backend {
  return {
    getJobs: vi.fn().mockResolvedValue([]),
    deleteJob: vi.fn(),
    restartClaudeJob: vi.fn(),
    convert: vi.fn(),
  } as unknown as Backend;
}

describe('useJobs warmup window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls at 3000ms initially (warmup active, no active jobs)', async () => {
    const backend = makeMockBackend();
    const setError = vi.fn();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    const callsWithMs = setIntervalSpy.mock.calls.filter(
      (c) => typeof c[1] === 'number'
    );
    const firstIntervalMs = callsWithMs[0]?.[1];
    expect(firstIntervalMs).toBe(3000);
  });

  it('surfaces a UserNotice when delete fails because the job is in progress', async () => {
    const backend = makeMockBackend();
    (backend.deleteJob as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Cannot delete job while it is in progress')
    );
    const setError = vi.fn();

    const { result } = renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.deleteJob(1 as JobsId);
    });

    expect(setError).toHaveBeenCalledWith(expect.any(UserNotice));
    const notice = setError.mock.calls[0][0] as UserNotice;
    expect(notice.message).toBe(
      'This job is still running. Wait for it to finish.'
    );
  });

  it('keeps the last jobs and stays silent when a poll hits a transient 503', async () => {
    const backend = makeMockBackend();
    const job = { id: 7, status: 'done' } as unknown as JobResponse;
    const transient = new Error(
      'HTTP error! GET /upload/jobs status: 503, message: Service Unavailable'
    ) as Error & { status?: number };
    transient.status = 503;
    (backend.getJobs as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([job])
      .mockRejectedValueOnce(transient);
    const setError = vi.fn();

    const { result } = renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.refreshJobs();
    });

    expect(setError).not.toHaveBeenCalled();
    expect(result.current.jobs).toEqual([job]);
  });

  it('stays silent on a network/fetch poll failure and keeps the last jobs', async () => {
    const backend = makeMockBackend();
    const job = { id: 9, status: 'done' } as unknown as JobResponse;
    const networkError = new Error(
      'Network error on GET /upload/jobs: Failed to fetch'
    ) as Error & { status?: number };
    networkError.status = 0;
    (backend.getJobs as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([job])
      .mockRejectedValueOnce(networkError);
    const setError = vi.fn();

    const { result } = renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.refreshJobs();
    });

    expect(setError).not.toHaveBeenCalled();
    expect(result.current.jobs).toEqual([job]);
  });

  it('propagates an auth failure from a poll so the redirect path fires', async () => {
    const backend = makeMockBackend();
    const unauthorized = new UserNotice('Unauthorized') as UserNotice & {
      status?: number;
    };
    unauthorized.status = 401;
    (backend.getJobs as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      unauthorized
    );
    const setError = vi.fn();

    renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    expect(setError).toHaveBeenCalledWith(unauthorized);
  });

  it('propagates a 403 forbidden poll failure instead of swallowing it', async () => {
    const backend = makeMockBackend();
    const forbidden = new Error(
      'HTTP error! GET /upload/jobs status: 403, message: Forbidden'
    ) as Error & { status?: number };
    forbidden.status = 403;
    (backend.getJobs as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      forbidden
    );
    const setError = vi.fn();

    renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    expect(setError).toHaveBeenCalledWith(forbidden);
  });

  it('switches to 10000ms after warmup expires with no active jobs', async () => {
    const backend = makeMockBackend();
    const setError = vi.fn();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    renderHook(() => useJobs(backend, setError));

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(16000);
      await Promise.resolve();
    });

    const callsWithMs = setIntervalSpy.mock.calls.filter(
      (c) => typeof c[1] === 'number'
    );
    const lastIntervalMs = callsWithMs[callsWithMs.length - 1]?.[1];
    expect(lastIntervalMs).toBe(10000);
  });
});

describe('useJobs restart guard', () => {
  function failedClaudeJob(reason: string): JobResponse {
    return {
      id: 11,
      type: 'claude',
      object_id: 'obj-1',
      status: 'failed',
      title: 'Deck',
      job_reason_failure: reason,
      restartable: true,
    } as unknown as JobResponse;
  }

  function taggedError(status: number, code: string): Error {
    const error = new Error(code) as Error & { status?: number; code?: string };
    error.status = status;
    error.code = code;
    return error;
  }

  it('marks the job expired on a workspace_gone 409 without raising an error', async () => {
    const backend = makeMockBackend();
    (
      backend.restartClaudeJob as ReturnType<typeof vi.fn>
    ).mockRejectedValueOnce(taggedError(409, 'workspace_gone'));
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.restartJob(failedClaudeJob('boom'));
    });

    expect(setError).not.toHaveBeenCalled();
    expect(result.current.restartUi['obj-1']).toMatchObject({
      expired: true,
      inFlight: false,
    });
  });

  const aiGiftLocales = import.meta.glob<{ default: { busyRestart: string } }>(
    '../../../lib/i18n/locales/*/aiGift.json',
    { eager: true }
  );

  function busyNoticeIn(language: string): string {
    const locale =
      aiGiftLocales[`../../../lib/i18n/locales/${language}/aiGift.json`];
    if (locale == null) throw new Error(`no aiGift locale for ${language}`);
    return locale.default.busyRestart;
  }

  describe('a restart refused because another conversion uses the gift', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each(SUPPORTED_LANGUAGES)(
      'shows the translated gift-busy notice in %s',
      async (language) => {
        await i18n.changeLanguage(language);
        await i18n.loadNamespaces('aiGift');
        const backend = makeMockBackend();
        (
          backend.restartClaudeJob as ReturnType<typeof vi.fn>
        ).mockRejectedValueOnce(taggedError(409, 'ai-gift-busy'));
        const setError = vi.fn();
        const { result } = renderHook(() => useJobs(backend, setError));
        await act(async () => {
          await Promise.resolve();
        });

        await act(async () => {
          await result.current.restartJob(failedClaudeJob('boom'));
        });

        const notice = setError.mock.calls[0][0] as UserNotice;
        expect(notice).toBeInstanceOf(UserNotice);
        expect(notice.message).toBe(busyNoticeIn(language));
      }
    );
  });

  const aiCreditsLocales = import.meta.glob<{
    default: { busyRestart: string };
  }>('../../../lib/i18n/locales/*/aicredits.json', { eager: true });

  describe('a restart refused because another conversion uses bought credits', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each(SUPPORTED_LANGUAGES)(
      'shows the translated credits-busy notice in %s',
      async (language) => {
        await i18n.changeLanguage(language);
        await i18n.loadNamespaces('aicredits');
        const backend = makeMockBackend();
        (
          backend.restartClaudeJob as ReturnType<typeof vi.fn>
        ).mockRejectedValueOnce(taggedError(409, 'ai-credits-busy'));
        const setError = vi.fn();
        const { result } = renderHook(() => useJobs(backend, setError));
        await act(async () => {
          await Promise.resolve();
        });

        await act(async () => {
          await result.current.restartJob(failedClaudeJob('boom'));
        });

        const notice = setError.mock.calls[0][0] as UserNotice;
        const expected =
          aiCreditsLocales[
            `../../../lib/i18n/locales/${language}/aicredits.json`
          ]?.default.busyRestart;
        expect(notice).toBeInstanceOf(UserNotice);
        expect(expected).toEqual(expect.any(String));
        expect(notice.message).toBe(expected);
      }
    );
  });

  const chatLocales = import.meta.glob<{
    default: {
      errors: { aiProviderUnavailable: string; aiProviderChanged: string };
    };
  }>('../../../lib/i18n/locales/*/chat.json', { eager: true });

  describe('a restart refused because the chosen AI provider is not offered', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each(SUPPORTED_LANGUAGES)(
      'shows the translated provider refusal in %s, not the status line',
      async (language) => {
        await i18n.changeLanguage(language);
        await i18n.loadNamespaces('chat');
        const backend = makeMockBackend();
        (
          backend.restartClaudeJob as ReturnType<typeof vi.fn>
        ).mockRejectedValueOnce(taggedError(409, 'ai_provider_unavailable'));
        const setError = vi.fn();
        const { result } = renderHook(() => useJobs(backend, setError));
        await act(async () => {
          await Promise.resolve();
        });

        await act(async () => {
          await result.current.restartJob(failedClaudeJob('boom'));
        });

        const notice = setError.mock.calls[0][0] as UserNotice;
        const expected =
          chatLocales[`../../../lib/i18n/locales/${language}/chat.json`]
            ?.default.errors.aiProviderUnavailable;
        expect(notice).toBeInstanceOf(UserNotice);
        expect(expected).toEqual(expect.any(String));
        expect(notice.message).toBe(expected);
      }
    );
  });

  describe('a restart refused because the account changed AI provider since the upload', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it.each(SUPPORTED_LANGUAGES)(
      'says in %s that the provider changed and to upload again',
      async (language) => {
        await i18n.changeLanguage(language);
        await i18n.loadNamespaces('chat');
        const backend = makeMockBackend();
        (
          backend.restartClaudeJob as ReturnType<typeof vi.fn>
        ).mockRejectedValueOnce(taggedError(409, 'ai_provider_changed'));
        const setError = vi.fn();
        const { result } = renderHook(() => useJobs(backend, setError));
        await act(async () => {
          await Promise.resolve();
        });

        await act(async () => {
          await result.current.restartJob(failedClaudeJob('boom'));
        });

        const notice = setError.mock.calls[0][0] as UserNotice;
        const expected =
          chatLocales[`../../../lib/i18n/locales/${language}/chat.json`]
            ?.default.errors.aiProviderChanged;
        expect(notice).toBeInstanceOf(UserNotice);
        expect(expected).toEqual(expect.any(String));
        expect(notice.message).toBe(expected);
      }
    );
  });

  it('sends only one restart when the button is hammered before the first resolves', async () => {
    const backend = makeMockBackend();
    let release: () => void = () => {};
    (backend.restartClaudeJob as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    const job = failedClaudeJob('boom');
    await act(async () => {
      const first = result.current.restartJob(job);
      const second = result.current.restartJob(job);
      const third = result.current.restartJob(job);
      release();
      await Promise.all([first, second, third]);
    });

    expect(backend.restartClaudeJob).toHaveBeenCalledTimes(1);
  });

  it('marks the job exhausted when a restart fails again with the same reason', async () => {
    const backend = makeMockBackend();
    const job = failedClaudeJob('same reason');
    (backend.getJobs as ReturnType<typeof vi.fn>).mockResolvedValue([job]);
    (backend.restartClaudeJob as ReturnType<typeof vi.fn>).mockResolvedValue(
      {}
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.restartJob(job);
    });

    expect(result.current.restartUi['obj-1']).toMatchObject({
      exhausted: true,
    });
  });

  it('keeps the restart button when the retry fails with a different reason', async () => {
    const backend = makeMockBackend();
    const before = failedClaudeJob('first reason');
    const after = failedClaudeJob('second reason');
    (backend.getJobs as ReturnType<typeof vi.fn>).mockResolvedValue([after]);
    (backend.restartClaudeJob as ReturnType<typeof vi.fn>).mockResolvedValue(
      {}
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.restartJob(before);
    });

    expect(result.current.restartUi['obj-1']?.exhausted).not.toBe(true);
  });
});

describe('useJobs polling', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }

  function claudeJob(status: string, reason: string | null): JobResponse {
    return {
      id: 21,
      type: 'claude',
      object_id: 'obj-2',
      status,
      title: 'Deck',
      job_reason_failure: reason,
      restartable: true,
    } as unknown as JobResponse;
  }

  async function flush() {
    await act(async () => {
      await Promise.resolve();
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('stops polling while the tab is hidden and fetches at once when it returns', async () => {
    const backend = makeMockBackend();
    renderHook(() => useJobs(backend, vi.fn()));
    await flush();
    expect(backend.getJobs).toHaveBeenCalledTimes(1);

    act(() => setVisibility('hidden'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(backend.getJobs).toHaveBeenCalledTimes(1);

    await act(async () => {
      setVisibility('visible');
      await Promise.resolve();
    });
    expect(backend.getJobs).toHaveBeenCalledTimes(2);
  });

  it('keeps the same jobs array when a poll returns the same jobs', async () => {
    const backend = makeMockBackend();
    (backend.getJobs as ReturnType<typeof vi.fn>).mockImplementation(
      async () => [claudeJob('done', null)]
    );
    const { result } = renderHook(() => useJobs(backend, vi.fn()));
    await flush();
    const firstJobs = result.current.jobs;
    expect(firstJobs).toEqual([claudeJob('done', null)]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(backend.getJobs).toHaveBeenCalledTimes(2);
    expect(result.current.jobs).toBe(firstJobs);
  });

  it('settles a watched restart from the first poll after the tab returns', async () => {
    const backend = makeMockBackend();
    const failed = claudeJob('failed', 'same reason');
    (backend.getJobs as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([failed])
      .mockResolvedValueOnce([claudeJob('started', null)])
      .mockResolvedValueOnce([claudeJob('started', null)])
      .mockResolvedValue([claudeJob('failed', 'same reason')]);
    (backend.restartClaudeJob as ReturnType<typeof vi.fn>).mockResolvedValue(
      {}
    );
    const { result } = renderHook(() => useJobs(backend, vi.fn()));
    await flush();

    await act(async () => {
      await result.current.restartJob(failed);
    });
    await flush();
    expect(backend.getJobs).toHaveBeenCalledTimes(3);
    expect(result.current.restartUi['obj-2']?.exhausted).toBe(false);

    act(() => setVisibility('hidden'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(result.current.restartUi['obj-2']?.exhausted).toBe(false);

    await act(async () => {
      setVisibility('visible');
      await Promise.resolve();
    });

    expect(result.current.restartUi['obj-2']).toMatchObject({
      exhausted: true,
      inFlight: false,
    });
  });
});

describe('useJobs retry of a Notion deck', () => {
  function failedNotionJob(): JobResponse {
    return {
      id: 21,
      type: 'page',
      object_id: 'notion-page-1',
      status: 'failed',
      title: 'Biology',
    } as unknown as JobResponse;
  }

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('shows the one-at-a-time notice when a free retry is refused with 402', async () => {
    const backend = makeMockBackend();
    (backend.convert as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      jsonResponse(402, {
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      })
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.restartJob(failedNotionJob());
    });

    expect(setError).toHaveBeenCalledTimes(1);
    const notice = setError.mock.calls[0][0] as UserNotice;
    expect(notice).toBeInstanceOf(UserNotice);
    expect(notice.message).toBe(
      'Free plan converts one page at a time. Wait for the current one to finish, then try again.'
    );
  });

  it('refreshes the list without an error when the retry is accepted', async () => {
    const backend = makeMockBackend();
    (backend.convert as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      jsonResponse(202, {})
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });
    const pollsBefore = (backend.getJobs as ReturnType<typeof vi.fn>).mock.calls
      .length;

    await act(async () => {
      await result.current.restartJob(failedNotionJob());
    });

    expect(backend.convert).toHaveBeenCalledWith(
      'notion-page-1',
      'page',
      'Biology'
    );
    expect(setError).not.toHaveBeenCalled();
    expect(
      (backend.getJobs as ReturnType<typeof vi.fn>).mock.calls.length
    ).toBe(pollsBefore + 1);
  });

  it('stays silent on a 402 that is not the one-at-a-time refusal', async () => {
    const backend = makeMockBackend();
    (backend.convert as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      jsonResponse(402, { reason: 'monthly_limit', limit: 100 })
    );
    const setError = vi.fn();
    const { result } = renderHook(() => useJobs(backend, setError));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.restartJob(failedNotionJob());
    });

    expect(setError).not.toHaveBeenCalled();
  });
});
