// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acknowledgeAnkiWeb,
  cancelPendingSync,
  fetchUserPreferences,
  hydrateFromServer,
  migrateToServer,
  scheduleSync,
  syncPreferencesNow,
} from './userPreferencesSync';
import {
  noteSessionAiProvider,
  rememberAiSettingProvider,
  resetSessionAiProviderForTests,
} from './aiConsent';
import i18n from '../i18n';

const setCookie = (value: string) => {
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => value,
  });
};

const setSessionHint = (signedIn: boolean) => {
  if (signedIn) {
    document.documentElement.dataset.auth = '1';
  } else {
    delete document.documentElement.dataset.auth;
  }
};

const flushDebounce = async () => {
  vi.advanceTimersByTime(600);
  await Promise.resolve();
  await Promise.resolve();
};

describe('userPreferencesSync — signed-out page (no session hint)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    setSessionHint(false);
    setCookie('');
    localStorage.clear();
    localStorage.setItem('2anki-theme', 'dark');
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    cancelPendingSync();
    fetchSpy.mockRestore();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('scheduleSync does not call the preferences endpoint', async () => {
    scheduleSync();
    await flushDebounce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('scheduleSync ignores a script-readable token cookie the server did not vouch for', async () => {
    setCookie('token=abc123');
    scheduleSync();
    await flushDebounce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetchUserPreferences returns null without calling fetch', async () => {
    const result = await fetchUserPreferences();
    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('acknowledgeAnkiWeb still writes localStorage but does not call fetch', async () => {
    await acknowledgeAnkiWeb();
    expect(localStorage.getItem('ankify_anki_web_acknowledged')).toBe('true');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('syncPreferencesNow succeeds without calling fetch, since this browser holds the settings', async () => {
    await expect(syncPreferencesNow()).resolves.toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('userPreferencesSync — right after a password sign-in', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setSessionHint(false);
    setCookie('');
    localStorage.clear();
    localStorage.setItem('2anki-theme', 'dark');
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    localStorage.clear();
  });

  it("migrateToServer posts this browser's settings although the session cookie is unreadable", async () => {
    await migrateToServer();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/users/me/preferences/migrate',
      expect.objectContaining({ method: 'POST', credentials: 'include' })
    );
  });

  it('hydrateFromServer reads the account settings although the session cookie is unreadable', async () => {
    await hydrateFromServer();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/users/me/preferences',
      expect.objectContaining({ credentials: 'include' })
    );
  });
});

describe('userPreferencesSync — signed-in page (server session hint)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    setSessionHint(true);
    setCookie('other=value');
    localStorage.clear();
    localStorage.setItem('2anki-theme', 'dark');
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    cancelPendingSync();
    fetchSpy.mockRestore();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('scheduleSync PATCHes the preferences endpoint after the debounce window', async () => {
    scheduleSync();
    await flushDebounce();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/users/me/preferences',
      expect.objectContaining({ method: 'PATCH' })
    );
  });

  it('scheduleSync collects boolean toggle keys saved as defaults', async () => {
    localStorage.setItem('basic-reversed', 'true');
    localStorage.setItem('download-pdfs', 'true');
    localStorage.setItem('field-mapping', '{"front":"Term"}');

    scheduleSync();
    await flushDebounce();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toMatchObject({
      'basic-reversed': 'true',
      'download-pdfs': 'true',
      'field-mapping': '{"front":"Term"}',
    });
  });

  it('scheduleSync writes a nested-toggle choice saved in this browser to the account', async () => {
    localStorage.setItem('promote-nested-toggles', 'true');

    scheduleSync();
    await flushDebounce();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toMatchObject({
      'promote-nested-toggles': 'true',
    });
  });

  it('migrateToServer carries a nested-toggle choice saved while signed out', async () => {
    localStorage.setItem('promote-nested-toggles', 'true');

    await migrateToServer();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toMatchObject({
      'promote-nested-toggles': 'true',
    });
  });

  it('scheduleSync leaves a leftover parent-context in this browser off the account', async () => {
    localStorage.setItem('cloze', 'true');
    localStorage.setItem('parent-context', 'true');

    scheduleSync();
    await flushDebounce();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toEqual({ cloze: 'true' });
  });

  it('scheduleSync carries the time of the last card style change', async () => {
    localStorage.setItem('font-size', '32');
    localStorage.setItem('style-changed-at', '1793275200');

    scheduleSync();
    await flushDebounce();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toMatchObject({
      'font-size': '32',
      'style-changed-at': '1793275200',
    });
  });

  it('scheduleSync includes the stored language in the PATCH body', async () => {
    localStorage.setItem('2anki-language', 'de');

    scheduleSync();
    await flushDebounce();

    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.language).toBe('de');
  });

  it('syncPreferencesNow names the company the AI setting was agreed for', async () => {
    noteSessionAiProvider('openai');
    localStorage.setItem('claude-ai-flashcards', 'true');
    rememberAiSettingProvider('claude-ai-flashcards');
    try {
      await syncPreferencesNow();
    } finally {
      resetSessionAiProviderForTests();
    }

    expect(
      JSON.parse((fetchSpy.mock.calls[0][1] as { body: string }).body)
    ).toMatchObject({
      cardOptions: { 'claude-ai-flashcards': 'true' },
      agreedAiProvider: 'openai',
    });
  });

  it('syncPreferencesNow PATCHes at once and replaces the pending debounced sync', async () => {
    localStorage.setItem('deckName', 'Pharmacology');
    scheduleSync();

    await expect(syncPreferencesNow()).resolves.toBe(true);
    await flushDebounce();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (fetchSpy.mock.calls[0][1] as { body: string }).body
    );
    expect(body.cardOptions).toEqual({ deckName: 'Pharmacology' });
  });

  it('syncPreferencesNow reports a refused save', async () => {
    fetchSpy.mockResolvedValue(new Response('{}', { status: 500 }));

    await expect(syncPreferencesNow()).resolves.toBe(false);
  });

  it('syncPreferencesNow treats an expired session as a save kept on this device', async () => {
    localStorage.setItem('deckName', 'Pharmacology');
    fetchSpy.mockResolvedValue(new Response('{}', { status: 401 }));

    await expect(syncPreferencesNow()).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('syncPreferencesNow reports an unreachable server', async () => {
    fetchSpy.mockRejectedValue(new TypeError('offline'));

    await expect(syncPreferencesNow()).resolves.toBe(false);
  });
});

describe('userPreferencesSync — hydrate (authenticated)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setSessionHint(true);
    setCookie('');
    localStorage.clear();
  });

  afterEach(async () => {
    fetchSpy.mockRestore();
    localStorage.clear();
    await i18n.changeLanguage('en');
  });

  it('writes boolean toggle keys from the server back to localStorage', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          cardOptions: { 'basic-reversed': 'true', cherry: 'true' },
          theme: null,
          ankiWebAcknowledgedAt: null,
        }),
        { status: 200 }
      )
    );

    await hydrateFromServer();

    expect(localStorage.getItem('basic-reversed')).toBe('true');
    expect(localStorage.getItem('cherry')).toBe('true');
  });

  it('lets an account that already chose nested toggles overwrite a choice made while signed out', async () => {
    localStorage.setItem('promote-nested-toggles', 'true');
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          cardOptions: { 'promote-nested-toggles': 'false' },
          theme: null,
          ankiWebAcknowledgedAt: null,
        }),
        { status: 200 }
      )
    );

    await hydrateFromServer();

    expect(localStorage.getItem('promote-nested-toggles')).toBe('false');
  });

  it('applies a server language to i18n and localStorage', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          cardOptions: null,
          theme: null,
          language: 'de',
          ankiWebAcknowledgedAt: null,
        }),
        { status: 200 }
      )
    );

    await hydrateFromServer();

    expect(localStorage.getItem('2anki-language')).toBe('de');
    await vi.waitFor(() => expect(i18n.resolvedLanguage).toBe('de'));
  });

  it('sets the html lang to the language the account saved', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          cardOptions: null,
          theme: null,
          language: 'ru',
          ankiWebAcknowledgedAt: null,
        }),
        { status: 200 }
      )
    );

    await hydrateFromServer();

    await vi.waitFor(() => expect(document.documentElement.lang).toBe('ru'));
  });
  it('keeps the Word layout choice on the account, out of this browser', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          cardOptions: { 'word-layout': 'labels', cloze: 'false' },
          theme: null,
          language: null,
          ankiWebAcknowledgedAt: null,
        }),
        { status: 200 }
      )
    );

    await hydrateFromServer();

    expect(localStorage.getItem('cloze')).toBe('false');
    expect(localStorage.getItem('word-layout')).toBeNull();
  });
});
