import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPassToken, storePassToken } from '../anonymousPass';
import { getUserLocals, resetLastDeckMoveForTests } from './getUserLocals';
import {
  getLastDeckStore,
  keepLastDeck,
  lastDeckGoneAtSignIn,
  resetLastDeckStoreForTests,
} from '../upload/lastDeck';

describe('getUserLocals', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('document', cookieJar());
    resetLastDeckStoreForTests();
    resetLastDeckMoveForTests();
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ locals: {} }), { status: 200 })
    );
  });

  afterEach(() => {
    clearPassToken();
    fetchSpy.mockReset();
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
  });

  it('sends the stored pass token so a pass bought before signing up moves to the account', async () => {
    storePassToken('cs_bought_anon');

    await getUserLocals();

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('users/debug/locals'),
      expect.objectContaining({
        credentials: 'include',
        headers: { 'X-Pass-Claim': 'cs_bought_anon' },
      })
    );
  });

  it('sends no pass header when no pass was bought in this browser', async () => {
    await getUserLocals();

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('users/debug/locals'),
      expect.objectContaining({ credentials: 'include', headers: undefined })
    );
  });

  it('forgets a signed-out deck once the visitor is signed in', async () => {
    await keepInThisSession();
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ locals: {}, user: { id: 9 } }), {
        status: 200,
      })
    );

    await getUserLocals();

    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
  });

  it('moves a signed-out deck into the account once the visitor is signed in', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response(JSON.stringify({ downloadKey: 'k.apkg' }), {
            status: 200,
          })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    expect(claimCalls()[0][1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({
        recoveryToken: keptDeck().recoveryToken,
        deckName: 'Biology.apkg',
      }),
    });
    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
  });

  it('posts the deck once when two reads land together', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : signedInLocals()
    );

    await Promise.all([getUserLocals(), getUserLocals()]);

    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
    expect(claimCalls()).toHaveLength(1);
  });

  it('forgets the deck when the server no longer has it', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 404 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
  });

  it('names the deck the server no longer had, so the page can ask for the file again', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 404 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(() => expect(lastDeckGoneAtSignIn()).toBe('Biology.apkg'));
  });

  it.each([[200], [400], [503]])(
    'names no lost deck when the move answers %s',
    async (status) => {
      await keepInThisSession();
      fetchSpy.mockImplementation(async (url: string) =>
        url.endsWith('upload/claim/recovery')
          ? new Response('{}', { status })
          : signedInLocals()
      );

      await getUserLocals();

      await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
      await settleClaim();
      expect(lastDeckGoneAtSignIn()).toBeNull();
    }
  );

  it('keeps the deck for the next read when the move fails on the server', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 503 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    await settleClaim();
    expect(await getLastDeckStore().load()).toMatchObject(keptDeck());
  });

  it('keeps the deck for the next read when the move cannot reach the server', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith('upload/claim/recovery')) {
        throw new TypeError('Failed to fetch');
      }
      return signedInLocals();
    });

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    await settleClaim();
    expect(await getLastDeckStore().load()).toMatchObject(keptDeck());
  });

  it('tries a failed move once per page load, not on every read', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 503 })
        : signedInLocals()
    );

    await getUserLocals();
    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    await settleClaim();
    await getUserLocals();
    await settleClaim();

    expect(claimCalls()).toHaveLength(1);
    expect(await getLastDeckStore().load()).toMatchObject(keptDeck());
  });

  it('claims nothing, names nothing and forgets a deck made in an earlier browser session', async () => {
    await keepInThisSession();
    closeAndReopenBrowser();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 404 })
        : signedInLocals()
    );

    await getUserLocals();
    await settleClaim();

    expect(claimCalls()).toHaveLength(0);
    expect(lastDeckGoneAtSignIn()).toBeNull();
    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('claims nothing and forgets a deck kept before decks carried their browser session', async () => {
    await getLastDeckStore().save(keptDeck());
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : signedInLocals()
    );

    await getUserLocals();
    await settleClaim();

    expect(claimCalls()).toHaveLength(0);
    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('claims nothing for a pass holder whose deck was made in an earlier browser session', async () => {
    storePassToken('cs_pass');
    await keepInThisSession();
    closeAndReopenBrowser();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : signedInLocals()
    );

    await getUserLocals();
    await settleClaim();

    expect(claimCalls()).toHaveLength(0);
  });

  it('moves the newer deck another tab made in the same browser session', async () => {
    await keepInThisSession();
    await keepLastDeck(
      { recoveryToken: LATER_TOKEN, deckName: 'Chemistry.apkg' },
      () => KEPT_AT
    );
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    expect(claimCalls()[0][1]).toMatchObject({
      body: JSON.stringify({
        recoveryToken: LATER_TOKEN,
        deckName: 'Chemistry.apkg',
      }),
    });
  });

  it("moves a pass holder's deck made in this browser session", async () => {
    storePassToken('cs_pass');
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
  });

  it('moves the deck into whichever account signs in during the browser session that made it', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 200 })
        : new Response(JSON.stringify({ locals: {}, user: { id: 42 } }), {
            status: 200,
          })
    );

    await getUserLocals();

    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
  });

  it.each([[401], [403], [409]])(
    'keeps the deck for the next page load when the move answers %s',
    async (status) => {
      await keepInThisSession();
      fetchSpy.mockImplementation(async (url: string) =>
        url.endsWith('upload/claim/recovery')
          ? new Response('{}', { status })
          : signedInLocals()
      );

      await getUserLocals();

      await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
      await settleClaim();
      expect(await getLastDeckStore().load()).toMatchObject(keptDeck());
    }
  );

  it('forgets a deck the server refuses as malformed', async () => {
    await keepInThisSession();
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith('upload/claim/recovery')
        ? new Response('{}', { status: 400 })
        : signedInLocals()
    );

    await getUserLocals();

    await vi.waitFor(async () =>
      expect(await getLastDeckStore().load()).toBeNull()
    );
  });

  it('posts nothing for a signed-in visitor with no signed-out deck', async () => {
    fetchSpy.mockImplementation(async () => signedInLocals());

    await getUserLocals();
    await settleClaim();

    expect(claimCalls()).toHaveLength(0);
  });

  it('keeps the deck while the visitor is signed out', async () => {
    await keepInThisSession();

    await getUserLocals();
    await settleClaim();

    expect(await getLastDeckStore().load()).toMatchObject(keptDeck());
    expect(claimCalls()).toHaveLength(0);
  });

  function claimCalls() {
    return fetchSpy.mock.calls.filter(([url]) =>
      String(url).endsWith('upload/claim/recovery')
    );
  }
});

const KEPT_AT = Date.now();
const LATER_TOKEN = '7d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e';

function keptDeck() {
  return {
    recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
    deckName: 'Biology.apkg',
    savedAt: KEPT_AT,
  };
}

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

function closeAndReopenBrowser(): void {
  vi.stubGlobal('document', cookieJar());
}

async function keepInThisSession(): Promise<void> {
  const { recoveryToken, deckName } = keptDeck();
  await keepLastDeck({ recoveryToken, deckName }, () => KEPT_AT);
}

function signedInLocals(): Response {
  return new Response(JSON.stringify({ locals: {}, user: { id: 9 } }), {
    status: 200,
  });
}

async function settleClaim(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
