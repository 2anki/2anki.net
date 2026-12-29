import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserSessionForGuestRecord,
  createIndexedDbLastDeckStore,
  createMemoryLastDeckStore,
  forgetLastDeck,
  getLastDeckStore,
  keepLastDeck,
  LAST_DECK_TTL_MS,
  lastDeckExpiresAt,
  loadLastDeckOfThisSession,
  resetLastDeckStoreForTests,
  installLastDeckStoreForTests,
  type LastDeck,
} from './lastDeck';

const TOKEN = '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b';
const LATER_TOKEN = '7d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e';

function lastDeck(overrides: Partial<LastDeck> = {}): LastDeck {
  return {
    recoveryToken: TOKEN,
    deckName: 'Biology.apkg',
    savedAt: 1_000,
    ...overrides,
  };
}

describe('createMemoryLastDeckStore', () => {
  it('returns the deck that was kept', async () => {
    const store = createMemoryLastDeckStore(() => 2_000);
    await store.save(lastDeck());
    expect(await store.load()).toEqual(lastDeck());
  });

  it('forgets the deck once it is a day old', async () => {
    const store = createMemoryLastDeckStore(() => 1_000 + LAST_DECK_TTL_MS);
    await store.save(lastDeck());
    expect(await store.load()).toBeNull();
  });

  it('returns nothing after clear', async () => {
    const store = createMemoryLastDeckStore(() => 2_000);
    await store.save(lastDeck());
    await store.clear();
    expect(await store.load()).toBeNull();
  });
});

describe('lastDeckExpiresAt', () => {
  it('is a day after the deck was kept', () => {
    expect(lastDeckExpiresAt(lastDeck({ savedAt: 5_000 }))).toBe(
      5_000 + LAST_DECK_TTL_MS
    );
  });
});

function cookieJar(): Pick<Document, 'cookie'> {
  const jar = new Map<string, string>();
  return {
    get cookie() {
      return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    set cookie(written: string) {
      const [pair] = written.split(';');
      const split = pair.indexOf('=');
      jar.set(pair.slice(0, split).trim(), pair.slice(split + 1));
    },
  };
}

describe('browserSessionForGuestRecord', () => {
  function recordingDocument(): { written: string[] } & Pick<
    Document,
    'cookie'
  > {
    const jar = cookieJar();
    const written: string[] = [];
    return {
      written,
      get cookie() {
        return jar.cookie;
      },
      set cookie(value: string) {
        written.push(value);
        jar.cookie = value;
      },
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes a session cookie that ends with the browser', () => {
    const doc = recordingDocument();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('location', { protocol: 'http:' });

    browserSessionForGuestRecord();

    expect(doc.written).toHaveLength(1);
    expect(doc.written[0]).toMatch(
      /^2anki_deck_session=[0-9a-f-]{36}; Path=\/; SameSite=Lax/
    );
    expect(doc.written[0]).not.toMatch(/expires|max-age/i);
    expect(doc.written[0]).not.toMatch(/Secure/);
  });

  it('marks the session cookie Secure over https', () => {
    const doc = recordingDocument();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('location', { protocol: 'https:' });

    browserSessionForGuestRecord();

    expect(doc.written[0]).toMatch(/; Secure/);
  });

  it('reads the whole session value when it holds an equals sign', () => {
    vi.stubGlobal('document', { cookie: '2anki_deck_session=abc=def' });

    expect(browserSessionForGuestRecord()).toBe('abc=def');
  });

  it('keeps no session on a browser without crypto.randomUUID', () => {
    const doc = recordingDocument();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('crypto', {});

    expect(browserSessionForGuestRecord()).toBeNull();
    expect(doc.written).toEqual([]);
  });
});

describe('keepLastDeck', () => {
  beforeEach(() => {
    vi.stubGlobal('document', cookieJar());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('keeps the deck of a signed-out upload, with or without a pass', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const now = Date.now();

    await keepLastDeck(
      { recoveryToken: TOKEN, deckName: 'Biology.apkg' },
      () => now
    );

    expect(await getLastDeckStore().load()).toEqual({
      ...lastDeck({ savedAt: now }),
      browserSession: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('keeps nothing when the upload sent no recovery token', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await keepLastDeck({ recoveryToken: null, deckName: 'Biology.apkg' }, () =>
      Date.now()
    );

    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('says the deck will survive sign-in when a lasting store saved it', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');

    await expect(
      keepLastDeck(
        {
          recoveryToken: TOKEN,
          deckName: 'Biology.apkg',
        },
        () => Date.now()
      )
    ).resolves.toBe(true);
  });

  it('says the deck will not survive sign-in when the browser refuses the session cookie', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');
    vi.stubGlobal('document', {
      get cookie() {
        return '';
      },
      set cookie(_blocked: string) {},
    });

    await expect(
      keepLastDeck(
        {
          recoveryToken: TOKEN,
          deckName: 'Biology.apkg',
        },
        () => Date.now()
      )
    ).resolves.toBe(false);
  });

  it('says the deck will not survive sign-in when only this page holds it', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(
      keepLastDeck(
        {
          recoveryToken: TOKEN,
          deckName: 'Biology.apkg',
        },
        () => Date.now()
      )
    ).resolves.toBe(false);
    expect(await getLastDeckStore().load()).toMatchObject({
      recoveryToken: TOKEN,
    });
  });

  it('says the deck will not survive sign-in when the browser refuses the save', async () => {
    const open = vi.fn(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.stubGlobal('indexedDB', { open } as unknown as IDBFactory);

    await expect(
      keepLastDeck(
        {
          recoveryToken: TOKEN,
          deckName: 'Biology.apkg',
        },
        () => Date.now()
      )
    ).resolves.toBe(false);
  });

  it('stops waiting on a store that never answers and promises nothing', async () => {
    vi.useFakeTimers();
    try {
      installLastDeckStoreForTests(
        {
          save: () => new Promise<void>(() => {}),
          load: async () => null,
          clear: async () => {},
        },
        'lasting'
      );

      const kept = keepLastDeck({
        recoveryToken: TOKEN,
        deckName: 'Biology.apkg',
      });
      await vi.advanceTimersByTimeAsync(500);

      await expect(kept).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('promises nothing when the store holds a different deck after the save', async () => {
    installLastDeckStoreForTests(
      {
        save: () => Promise.reject(new Error('quota')),
        load: async () => lastDeck({ recoveryToken: LATER_TOKEN }),
        clear: async () => {},
      },
      'lasting'
    );

    await expect(
      keepLastDeck({
        recoveryToken: TOKEN,
        deckName: 'Biology.apkg',
      })
    ).resolves.toBe(false);
  });

  it('says the deck of an upload without a pass will survive sign-in', async () => {
    installLastDeckStoreForTests(createMemoryLastDeckStore(), 'lasting');

    await expect(
      keepLastDeck({ recoveryToken: TOKEN, deckName: 'Biology.apkg' }, () =>
        Date.now()
      )
    ).resolves.toBe(true);
  });

  it('replaces the earlier deck with the later one', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const now = Date.now();

    await keepLastDeck(
      { recoveryToken: TOKEN, deckName: 'Biology.apkg' },
      () => now
    );
    await keepLastDeck(
      {
        recoveryToken: LATER_TOKEN,
        deckName: 'Chemistry.apkg',
      },
      () => now + 1
    );

    expect(await getLastDeckStore().load()).toEqual({
      recoveryToken: LATER_TOKEN,
      deckName: 'Chemistry.apkg',
      savedAt: now + 1,
      browserSession: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });
});

describe('getLastDeckStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('reads a refused browser store as no deck', async () => {
    const open = vi.fn(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.stubGlobal('indexedDB', { open } as unknown as IDBFactory);
    const store = getLastDeckStore();

    await expect(store.save(lastDeck())).resolves.toBeUndefined();
    await expect(store.load()).resolves.toBeNull();
    await expect(store.clear()).resolves.toBeUndefined();
    expect(open).toHaveBeenCalled();
  });
});

describe('loadLastDeckOfThisSession', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('document', cookieJar());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('gives back the deck this browser session made', async () => {
    await keepLastDeck({ recoveryToken: TOKEN, deckName: 'Biology.apkg' });

    expect(await loadLastDeckOfThisSession()).toMatchObject({
      recoveryToken: TOKEN,
      deckName: 'Biology.apkg',
    });
  });

  it('gives back nothing and forgets a deck an earlier browser session made', async () => {
    await keepLastDeck({ recoveryToken: TOKEN, deckName: 'Biology.apkg' });
    vi.stubGlobal('document', cookieJar());

    expect(await loadLastDeckOfThisSession()).toBeNull();
    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('gives back nothing and forgets a deck kept before decks carried their browser session', async () => {
    await keepLastDeck({
      recoveryToken: LATER_TOKEN,
      deckName: 'Chemistry.apkg',
    });
    await getLastDeckStore().save(lastDeck({ savedAt: Date.now() }));

    expect(await loadLastDeckOfThisSession()).toBeNull();
    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('gives back nothing when there is no kept deck', async () => {
    expect(await loadLastDeckOfThisSession()).toBeNull();
  });
});

describe('createIndexedDbLastDeckStore', () => {
  it('rejects when the database cannot be opened, for the caller to absorb', async () => {
    const factory = {
      open: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    } as unknown as IDBFactory;
    const store = createIndexedDbLastDeckStore(factory);
    await expect(store.load()).rejects.toThrow('blocked');
  });
});

describe('forgetLastDeck', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('removes the kept deck', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await getLastDeckStore().save(lastDeck({ savedAt: Date.now() }));

    await forgetLastDeck();

    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('moves on when the browser store never answers', async () => {
    vi.useFakeTimers();
    const open = vi.fn(() => ({}) as IDBOpenDBRequest);
    vi.stubGlobal('indexedDB', { open } as unknown as IDBFactory);

    const forgotten = forgetLastDeck(500);
    await vi.advanceTimersByTimeAsync(500);

    await expect(forgotten).resolves.toBeUndefined();
  });
});
