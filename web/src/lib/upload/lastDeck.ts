import { runRequest } from './pendingUpload';

// A signed-out visitor gets the deck only as the response to the upload. The
// server keeps a copy for a day under the upload's recovery token, so this
// device remembers that token and the deck's name to offer the deck again.
// It sits in the pending-upload database under its own key, holds one deck
// at a time, moves to the account on sign-in, and is cleared on logout and
// account deletion. Only the browser session that made the deck may move it:
// a session cookie, shared by its tabs and dropped when the browser closes,
// keeps a later visitor on a shared computer from receiving it, short of the
// browser restoring that session.

export interface LastDeck {
  recoveryToken: string;
  deckName: string;
  savedAt: number;
  browserSession?: string;
}

export interface LastDeckStore {
  save(deck: LastDeck): Promise<void>;
  load(): Promise<LastDeck | null>;
  clear(): Promise<void>;
}

export const LAST_DECK_TTL_MS = 24 * 60 * 60 * 1000;

const RECORD_KEY = 'lastDeck';

export function lastDeckExpiresAt(deck: LastDeck): number {
  return deck.savedAt + LAST_DECK_TTL_MS;
}

function isFresh(deck: LastDeck, now: number): boolean {
  return now < lastDeckExpiresAt(deck);
}

export function createMemoryLastDeckStore(
  now: () => number = Date.now
): LastDeckStore {
  let current: LastDeck | null = null;
  return {
    save: async (deck) => {
      current = deck;
    },
    load: async () => {
      if (current != null && !isFresh(current, now())) current = null;
      return current;
    },
    clear: async () => {
      current = null;
    },
  };
}

export function createIndexedDbLastDeckStore(
  factory: IDBFactory,
  now: () => number = Date.now
): LastDeckStore {
  return {
    save: async (deck) => {
      await runRequest(factory, 'readwrite', (store) =>
        store.put(deck, RECORD_KEY)
      );
    },
    load: async () => {
      const deck = (await runRequest(factory, 'readonly', (store) =>
        store.get(RECORD_KEY)
      )) as LastDeck | undefined;
      if (deck == null) return null;
      if (isFresh(deck, now())) return deck;
      await runRequest(factory, 'readwrite', (store) =>
        store.delete(RECORD_KEY)
      );
      return null;
    },
    clear: async () => {
      await runRequest(factory, 'readwrite', (store) =>
        store.delete(RECORD_KEY)
      );
    },
  };
}

function quietAndInOrder(store: LastDeckStore): LastDeckStore {
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(operation: () => Promise<T>, fallback: T): Promise<T> => {
    const next = tail.then(operation).catch(() => fallback);
    tail = next;
    return next;
  };
  return {
    save: (deck) => inOrder(() => store.save(deck), undefined),
    load: () => inOrder(() => store.load(), null),
    clear: () => inOrder(() => store.clear(), undefined),
  };
}

export type StoreLifetime = 'lasting' | 'page';

let defaultStore: LastDeckStore | null = null;
let defaultStoreLifetime: StoreLifetime = 'page';

export function getLastDeckStore(): LastDeckStore {
  if (defaultStore == null) {
    const factory = globalThis.indexedDB;
    defaultStoreLifetime = factory == null ? 'page' : 'lasting';
    defaultStore = quietAndInOrder(
      factory == null
        ? createMemoryLastDeckStore()
        : createIndexedDbLastDeckStore(factory)
    );
  }
  return defaultStore;
}

const BROWSER_SESSION_COOKIE = '2anki_deck_session';

function readBrowserSession(): string | null {
  const cookies = globalThis.document?.cookie ?? '';
  for (const pair of cookies.split(';')) {
    const trimmed = pair.trim();
    const separator = trimmed.indexOf('=');
    if (separator < 0) continue;
    const name = trimmed.slice(0, separator);
    const value = trimmed.slice(separator + 1);
    if (name === BROWSER_SESSION_COOKIE && value.length > 0) {
      return value;
    }
  }
  return null;
}

export function browserSessionForGuestRecord(): string | null {
  const existing = readBrowserSession();
  if (existing != null || globalThis.document == null) return existing;
  const session = globalThis.crypto?.randomUUID?.();
  if (session == null) return null;
  const secure = globalThis.location?.protocol === 'https:' ? '; Secure' : '';
  globalThis.document.cookie = `${BROWSER_SESSION_COOKIE}=${session}; Path=/; SameSite=Lax${secure}`;
  return readBrowserSession();
}

export function isThisBrowserSession(browserSession?: string): boolean {
  const session = readBrowserSession();
  return session != null && browserSession === session;
}

// Every reader of the kept deck goes through here. A deck from an earlier
// browser session is neither claimed nor named, and the record is dropped,
// so the next person at a shared browser is not handed it by accident. This
// is not access control: the server checks the browser (anon_id cookie and
// recovery token), not the browser session.
export async function loadLastDeckOfThisSession(): Promise<LastDeck | null> {
  const store = getLastDeckStore();
  const deck = await store.load();
  if (deck == null) return null;
  if (isThisBrowserSession(deck.browserSession)) return deck;
  await store.clear();
  return null;
}

interface FinishedUpload {
  recoveryToken: string | null;
  deckName: string;
}

function keepsLastDeck(
  upload: FinishedUpload
): upload is FinishedUpload & { recoveryToken: string } {
  return upload.recoveryToken != null;
}

async function saveAndConfirm(
  upload: FinishedUpload & { recoveryToken: string },
  now: () => number
): Promise<boolean> {
  const store = getLastDeckStore();
  const browserSession = browserSessionForGuestRecord() ?? undefined;
  await store.save({
    recoveryToken: upload.recoveryToken,
    deckName: upload.deckName,
    savedAt: now(),
    browserSession,
  });
  if (defaultStoreLifetime !== 'lasting' || browserSession == null) {
    return false;
  }
  const kept = await store.load();
  return kept?.recoveryToken === upload.recoveryToken;
}

// Resolves true only when the record will still be there after the full page
// load a sign-in causes, so the page never promises a move it cannot make. The
// deck waits on this, so a browser store that never answers counts as not kept
// after a short wait while the save carries on.
export function keepLastDeck(
  upload: FinishedUpload,
  now: () => number = Date.now,
  waitMs = 500
): Promise<boolean> {
  if (!keepsLastDeck(upload)) return Promise.resolve(false);
  return Promise.race([
    saveAndConfirm(upload, now),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
  ]);
}

export function forgetLastDeck(waitMs = 500): Promise<void> {
  return Promise.race([
    getLastDeckStore().clear(),
    new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
  ]);
}

let goneAtSignIn: string | null = null;
const goneAtSignInListeners = new Set<() => void>();

function announceGoneAtSignIn(deckName: string | null): void {
  goneAtSignIn = deckName;
  goneAtSignInListeners.forEach((listener) => listener());
}

export function reportLastDeckGoneAtSignIn(deckName: string): void {
  announceGoneAtSignIn(deckName);
}

export function dismissLastDeckGoneAtSignIn(): void {
  if (goneAtSignIn != null) announceGoneAtSignIn(null);
}

export function lastDeckGoneAtSignIn(): string | null {
  return goneAtSignIn;
}

export function subscribeLastDeckGoneAtSignIn(
  listener: () => void
): () => void {
  goneAtSignInListeners.add(listener);
  return () => {
    goneAtSignInListeners.delete(listener);
  };
}

export function resetLastDeckStoreForTests(): void {
  defaultStore = null;
  defaultStoreLifetime = 'page';
  goneAtSignIn = null;
}

export function installLastDeckStoreForTests(
  store: LastDeckStore,
  lifetime: StoreLifetime
): void {
  defaultStore = quietAndInOrder(store);
  defaultStoreLifetime = lifetime;
}
