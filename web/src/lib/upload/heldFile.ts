import { runRequest, withinStorableSize } from './pendingUpload';

// A file a visitor picked, kept on this device while they sign in or sign up.
// Google and the email form both leave the page, and a File does not survive
// that, so it waits in the browser's own store, the one the upload page
// already uses to hand back an interrupted upload. It is handed back once,
// within the hour, only to the tab that picked it (a token in that tab's
// session storage must match) and only to the account that held it, if one
// did. It is deleted once taken or expired, and on logout.
export const HELD_FILE_TTL_MS = 60 * 60 * 1000;

interface HeldRecord {
  files: File[];
  savedAt: number;
  token: string;
  ownerId: number | null;
}

export interface HeldFileStore {
  save(files: File[], ownerId?: number | null): Promise<boolean>;
  take(ownerId?: number | null): Promise<File[] | null>;
  discard(): Promise<void>;
  clear(): Promise<void>;
  sweep(): Promise<void>;
}

export interface RecordStore {
  durable: boolean;
  put(record: HeldRecord): Promise<void>;
  get(): Promise<HeldRecord | null>;
  remove(): Promise<void>;
}

export function memoryRecords(durable: boolean): RecordStore {
  let current: HeldRecord | null = null;
  return {
    durable,
    put: async (record) => {
      current = record;
    },
    get: async () => current,
    remove: async () => {
      current = null;
    },
  };
}

function indexedDbRecords(factory: IDBFactory, recordKey: string): RecordStore {
  return {
    durable: true,
    put: async (record) => {
      await runRequest(factory, 'readwrite', (store) =>
        store.put(record, recordKey)
      );
    },
    get: async () =>
      ((await runRequest(factory, 'readonly', (store) =>
        store.get(recordKey)
      )) as HeldRecord | undefined) ?? null,
    remove: async () => {
      await runRequest(factory, 'readwrite', (store) =>
        store.delete(recordKey)
      );
    },
  };
}

function session(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function newToken(): string {
  return globalThis.crypto.randomUUID();
}

function heldByAnother(record: HeldRecord, ownerId: number | null): boolean {
  return record.ownerId != null && record.ownerId !== ownerId;
}

export function createHeldFileStore(
  records: RecordStore,
  tabKey: string,
  now: () => number = Date.now
): HeldFileStore {
  // Each operation reads the store only after the one before it is done, so a
  // discard sent while a save is still writing removes what that save wrote.
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation);
    tail = next.catch(() => undefined);
    return next;
  };

  return {
    // True only when the file is in a store that outlives the sign-in's page
    // load; the page says the file is kept only then.
    save: (files, ownerId = null) =>
      inOrder(async () => {
        const tab = session();
        if (!records.durable || tab == null) return false;
        if (withinStorableSize(files).length === 0) return false;
        const token = newToken();
        try {
          tab.setItem(tabKey, token);
          await records.put({ files, savedAt: now(), token, ownerId });
          return true;
        } catch {
          tab.removeItem(tabKey);
          return false;
        }
      }),
    take: (ownerId = null) =>
      inOrder(async () => {
        const tab = session();
        const token = tab?.getItem(tabKey) ?? null;
        try {
          const record = await records.get();
          if (record == null) {
            tab?.removeItem(tabKey);
            return null;
          }
          const expired = now() - record.savedAt > HELD_FILE_TTL_MS;
          const ours = token != null && record.token === token;
          if (expired || ours) {
            await records.remove();
          }
          if (ours) tab?.removeItem(tabKey);
          if (!ours || expired || heldByAnother(record, ownerId)) return null;
          return record.files.length > 0 ? record.files : null;
        } catch {
          return null;
        }
      }),
    // The person removed the file: it is gone from this device at once.
    discard: () =>
      inOrder(async () => {
        const tab = session();
        const token = tab?.getItem(tabKey) ?? null;
        tab?.removeItem(tabKey);
        try {
          const record = await records.get();
          if (record != null && record.token === token) await records.remove();
        } catch {
          return;
        }
      }),
    clear: () =>
      inOrder(async () => {
        try {
          await records.remove();
        } catch {
          return;
        }
      }),
    // Any visit clears a file past its hour, signed in or not.
    sweep: () =>
      inOrder(async () => {
        try {
          const record = await records.get();
          if (record != null && now() - record.savedAt > HELD_FILE_TTL_MS) {
            await records.remove();
          }
        } catch {
          return;
        }
      }),
  };
}

export const HELD_FILE_SURFACES = {
  aiGift: { recordKey: 'ai-gift-file', tabKey: '2anki-ai-gift-signup' },
  print: { recordKey: 'print-deck', tabKey: '2anki-print-signin' },
} as const;

export type HeldFileSurface = keyof typeof HELD_FILE_SURFACES;

const SURFACE_NAMES = Object.keys(HELD_FILE_SURFACES) as HeldFileSurface[];

function recordsOnThisDevice(recordKey: string): RecordStore {
  const factory = globalThis.indexedDB;
  return factory == null
    ? memoryRecords(false)
    : indexedDbRecords(factory, recordKey);
}

let recordsFor: (recordKey: string) => RecordStore = recordsOnThisDevice;
const storesOnThisDevice = new Map<HeldFileSurface, HeldFileStore>();

export function heldFileStoreOnThisDevice(
  surface: HeldFileSurface
): HeldFileStore {
  const existing = storesOnThisDevice.get(surface);
  if (existing != null) return existing;
  const { recordKey, tabKey } = HELD_FILE_SURFACES[surface];
  const store = createHeldFileStore(recordsFor(recordKey), tabKey);
  storesOnThisDevice.set(surface, store);
  return store;
}

// Logout and account deletion must not wait on a browser store that never
// answers: they move on after a short wait either way.
export function forgetHeldFiles(waitMs = 500): Promise<void> {
  const cleared = Promise.all(
    SURFACE_NAMES.map((surface) => heldFileStoreOnThisDevice(surface).clear())
  );
  return Promise.race([
    cleared.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
  ]);
}

export async function sweepHeldFiles(): Promise<void> {
  await Promise.all(
    SURFACE_NAMES.map((surface) => heldFileStoreOnThisDevice(surface).sweep())
  );
}

export function setHeldFileRecordsForTests(
  next: ((recordKey: string) => RecordStore) | null
): void {
  storesOnThisDevice.clear();
  recordsFor = next ?? recordsOnThisDevice;
}
