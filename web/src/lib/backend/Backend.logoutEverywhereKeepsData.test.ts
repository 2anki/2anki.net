import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from './api';
import { Backend } from './Backend';
import { SignOutEverywhereFailedError } from '../errors/SignOutEverywhereFailedError';
import {
  getLastDeckStore,
  resetLastDeckStoreForTests,
} from '../upload/lastDeck';

vi.mock('./api', () => ({
  del: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  redirectToLogin: vi.fn(),
}));

const respond = (status: number) =>
  ({ ok: status >= 200 && status < 300, status }) as unknown as Response;

const deckSavedJustNow = () => ({
  recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
  deckName: 'Biology.apkg',
  savedAt: Date.now(),
});

describe('logoutEverywhere that fails keeps this device signed in with its data', () => {
  const localStorageClear = vi.fn();
  const sessionStorageClear = vi.fn();
  let savedDeck: ReturnType<typeof deckSavedJustNow>;

  beforeEach(async () => {
    vi.clearAllMocks();
    resetLastDeckStoreForTests();
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('location', { href: '' });
    vi.stubGlobal('localStorage', {
      clear: localStorageClear,
      getItem: vi.fn(() => null),
    });
    vi.stubGlobal('sessionStorage', { clear: sessionStorageClear });
    savedDeck = deckSavedJustNow();
    await getLastDeckStore().save(savedDeck);
  });

  afterEach(() => {
    resetLastDeckStoreForTests();
    vi.unstubAllGlobals();
  });

  it.each([
    ['a 401', () => vi.mocked(api.post).mockResolvedValue(respond(401))],
    ['a 500', () => vi.mocked(api.post).mockResolvedValue(respond(500))],
    [
      'a network failure',
      () =>
        vi.mocked(api.post).mockRejectedValue(new TypeError('Failed to fetch')),
    ],
  ])('keeps local data on %s', async (_label, arrange) => {
    arrange();

    await expect(new Backend().logoutEverywhere()).rejects.toBeInstanceOf(
      SignOutEverywhereFailedError
    );

    expect(localStorageClear).not.toHaveBeenCalled();
    expect(sessionStorageClear).not.toHaveBeenCalled();
    expect(await getLastDeckStore().load()).toEqual(savedDeck);
  });
});
