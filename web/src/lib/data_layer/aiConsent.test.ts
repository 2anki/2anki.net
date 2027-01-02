// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getUserLocals } from '../backend/getUserLocals';
import { appendSavedCardSettings } from '../upload/savedCardSettings';
import { turnOffUploadAi } from './aiChoice';
import {
  aiSwitchMarker,
  noteSessionAiProvider,
  resetSessionAiProviderForTests,
} from './aiConsent';
import { saveValueInLocalStorage } from './saveValueInLocalStorage';
import {
  cancelPendingSync,
  hydrateFromServer,
  migrateToServer,
  syncHeldBackAiChoice,
  syncPreferencesNow,
} from './userPreferencesSync';

const FLAG = 'claude-ai-flashcards';
const IMAGE_QUIZ = 'image-quiz-html-to-anki';

let fetchMock: ReturnType<typeof vi.fn>;

const sentInUpload = (key: string) => {
  const formData = new FormData();
  appendSavedCardSettings(formData);
  return formData.get(key);
};

const syncedCardOptions = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init.body)).cardOptions);

beforeEach(() => {
  resetSessionAiProviderForTests();
  localStorage.clear();
  document.documentElement.dataset.auth = '1';
  fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cancelPendingSync();
  delete document.documentElement.dataset.auth;
  vi.unstubAllGlobals();
  localStorage.clear();
  resetSessionAiProviderForTests();
});

describe('the local AI choice and the company it was made for', () => {
  it.each([
    { current: 'anthropic', sent: 'true' },
    { current: 'openai', sent: 'false' },
    { current: 'mistral', sent: 'false' },
  ] as const)(
    'reads a choice stored without a company as $sent under $current',
    ({ current, sent }) => {
      localStorage.setItem(FLAG, 'true');
      noteSessionAiProvider(current);
      expect(sentInUpload(FLAG)).toBe(sent);
    }
  );

  it('keeps a choice made for the company still in use', () => {
    noteSessionAiProvider('openai');
    saveValueInLocalStorage(FLAG, 'true', null);
    noteSessionAiProvider('openai');
    expect(sentInUpload(FLAG)).toBe('true');
  });

  it('reads off once the session names another company, and stays off when it switches back', () => {
    noteSessionAiProvider('openai');
    saveValueInLocalStorage(FLAG, 'true', null);
    noteSessionAiProvider('anthropic');
    expect(sentInUpload(FLAG)).toBe('false');
    noteSessionAiProvider('openai');
    expect(sentInUpload(FLAG)).toBe('false');
  });

  it.each([
    { aiProviders: undefined, sent: 'true' },
    { aiProviders: { offered: ['anthropic'], chosen: null }, sent: 'true' },
    {
      aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
      sent: 'false',
    },
  ])(
    'sends $sent after reading a session with $aiProviders',
    async ({ aiProviders, sent }) => {
      localStorage.setItem(FLAG, 'true');
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ aiProviders }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await getUserLocals();
      expect(sentInUpload(FLAG)).toBe(sent);
    }
  );

  it('does not write a stale on back to the account', async () => {
    localStorage.setItem(FLAG, 'true');
    localStorage.setItem(IMAGE_QUIZ, 'true');
    noteSessionAiProvider('openai');
    await syncPreferencesNow();
    for (const options of syncedCardOptions()) {
      expect(options).not.toMatchObject({ [FLAG]: 'true' });
      expect(options).not.toMatchObject({ [IMAGE_QUIZ]: 'true' });
    }
    expect(syncedCardOptions()).toHaveLength(1);
  });

  it('holds an on back from the account until the session names the company', async () => {
    localStorage.setItem('deckName', 'Notes');
    saveValueInLocalStorage(FLAG, 'true', null);
    await syncPreferencesNow();
    expect(syncedCardOptions()).toEqual([{ deckName: 'Notes' }]);

    noteSessionAiProvider('anthropic');
    syncHeldBackAiChoice();
    await vi.waitFor(() =>
      expect(syncedCardOptions().at(-1)).toMatchObject({ [FLAG]: 'true' })
    );
  });

  const accountAnswers = (preferences: Record<string, unknown>) =>
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(preferences), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

  it.each([
    { named: 'openai', current: 'openai', sent: 'true' },
    { named: null, current: 'anthropic', sent: 'true' },
    { named: 'openai', current: 'anthropic', sent: 'false' },
    { named: null, current: 'openai', sent: 'false' },
    { named: undefined, current: 'openai', sent: 'false' },
    { named: 'someone-else', current: 'openai', sent: 'false' },
  ] as const)(
    'reads an on from an account that names $named as $sent under $current after a new login',
    async ({ named, current, sent }) => {
      accountAnswers({ cardOptions: { [FLAG]: 'true' }, aiProvider: named });
      await hydrateFromServer();
      noteSessionAiProvider(current);
      expect(sentInUpload(FLAG)).toBe(sent);
    }
  );

  it.each([
    { savedFor: 'openai', sent: 'false' },
    { savedFor: 'anthropic', sent: 'true' },
  ] as const)(
    'sends an on saved for $savedFor as $sent while no session has named a company',
    ({ savedFor, sent }) => {
      noteSessionAiProvider(savedFor);
      saveValueInLocalStorage(FLAG, 'true', null);
      resetSessionAiProviderForTests();
      expect(sentInUpload(FLAG)).toBe(sent);
    }
  );

  it('writes an on for OpenAI to the account once a session names OpenAI', async () => {
    noteSessionAiProvider('openai');
    saveValueInLocalStorage(FLAG, 'true', null);
    saveValueInLocalStorage(IMAGE_QUIZ, 'false', null);
    resetSessionAiProviderForTests();
    await syncPreferencesNow();
    expect(syncedCardOptions()).toEqual([{ [IMAGE_QUIZ]: 'false' }]);

    noteSessionAiProvider('openai');
    syncHeldBackAiChoice();
    await vi.waitFor(() =>
      expect(syncedCardOptions().at(-1)).toMatchObject({ [FLAG]: 'true' })
    );
  });

  const readSession = async (session: Record<string, unknown>) => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(session)));
    await getUserLocals();
  };
  const openAiSession = {
    user: { id: 7 },
    aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
  };
  const unreadSession = { user: { id: 7 }, aiProviders: null };

  it('keeps an on for OpenAI when a signed-in session comes without its providers', async () => {
    await readSession(openAiSession);
    saveValueInLocalStorage(FLAG, 'true', null);
    await readSession(unreadSession);

    expect(localStorage.getItem(FLAG)).toBe('true');
    expect(sentInUpload(FLAG)).toBe('false');
    await syncPreferencesNow();
    for (const options of syncedCardOptions()) {
      expect(options).not.toHaveProperty(FLAG);
    }

    await readSession(openAiSession);
    expect(sentInUpload(FLAG)).toBe('true');
  });

  it('marks a company change that a session without its providers came between', async () => {
    await readSession(openAiSession);
    await readSession(unreadSession);
    expect(aiSwitchMarker()).toBeNull();

    await readSession({
      user: { id: 7 },
      aiProviders: { offered: ['anthropic', 'openai'], chosen: 'anthropic' },
    });
    expect(aiSwitchMarker()).not.toBeNull();
  });

  it('lets the off of the account win over an on left in this browser', async () => {
    noteSessionAiProvider('openai');
    saveValueInLocalStorage(FLAG, 'true', null);
    accountAnswers({ cardOptions: { [FLAG]: 'false' }, aiProvider: 'openai' });
    await hydrateFromServer();
    expect(sentInUpload(FLAG)).toBe('false');
  });

  it('keeps an on left in this browser for another company off when the account has no setting', async () => {
    localStorage.setItem(FLAG, 'true');
    accountAnswers({
      cardOptions: { deckName: 'Notes' },
      aiProvider: 'openai',
    });
    await hydrateFromServer();
    noteSessionAiProvider('openai');
    expect(sentInUpload(FLAG)).toBe('false');
  });

  it('does not hand a new login an on whose company no session has named', async () => {
    localStorage.setItem('deckName', 'Notes');
    localStorage.setItem(FLAG, 'true');
    await migrateToServer();
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init.body)).cardOptions).toEqual({
      deckName: 'Notes',
    });
  });

  it('turns cards and image quizzes off here and leaves the account write to the provider change', () => {
    noteSessionAiProvider('anthropic');
    saveValueInLocalStorage(FLAG, 'true', null);
    saveValueInLocalStorage(IMAGE_QUIZ, 'true', null);
    turnOffUploadAi();
    expect(sentInUpload(FLAG)).toBe('false');
    expect(sentInUpload(IMAGE_QUIZ)).toBe('false');
    expect(localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    expect(syncedCardOptions()).toEqual([]);
  });
});
