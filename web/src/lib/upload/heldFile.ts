import { runRequest, withinStorableSize } from './pendingUpload';

// A file a signed-out visitor picked, kept on this device while they sign in
// or sign up. Google and the email form both leave the page, and a File does
// not survive that, so it waits in the browser's own store, the one the
// upload page already uses to hand back an interrupted upload. It is handed
// back once, within the hour, only to the tab that picked it (a token in that
// tab's session storage must match), and deleted once taken or expired.
export const HELD_FILE_TTL_MS = 60 * 60 * 1000;

interface HeldRecord {
  files: File[];
  savedAt: number;
  token: string;
}

export interface HeldFileStore {
  save(files: File[]): Promise<boolean>;
  take(): Promise<File[] | null>;
  discard(): Promise<void>;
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

export function createHeldFileStore(
  records: RecordStore,
  tabKey: string,
  now: () => number = Date.now
): HeldFileStore {
  return {
    // True only when the file is in a store that outlives the sign-in's page
    // load; the page says the file is kept only then.
    save: async (files) => {
      const tab = session();
      if (!records.durable || tab == null) return false;
      if (withinStorableSize(files).length === 0) return false;
      const token = newToken();
      try {
        await records.put({ files, savedAt: now(), token });
        tab.setItem(tabKey, token);
        return true;
      } catch {
        return false;
      }
    },
    take: async () => {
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
        if (!ours || expired) return null;
        return record.files.length > 0 ? record.files : null;
      } catch {
        return null;
      }
    },
    // The person removed the file: it is gone from this device at once.
    discard: async () => {
      const tab = session();
      const token = tab?.getItem(tabKey) ?? null;
      tab?.removeItem(tabKey);
      try {
        const record = await records.get();
        if (record != null && record.token === token) await records.remove();
      } catch {
        return;
      }
    },
    // Any visit clears a file past its hour, signed in or not.
    sweep: async () => {
      try {
        const record = await records.get();
        if (record != null && now() - record.savedAt > HELD_FILE_TTL_MS) {
          await records.remove();
        }
      } catch {
        return;
      }
    },
  };
}

export function heldFileStoreOnThisDevice(
  recordKey: string,
  tabKey: string
): HeldFileStore {
  const factory = globalThis.indexedDB;
  return createHeldFileStore(
    factory == null
      ? memoryRecords(false)
      : indexedDbRecords(factory, recordKey),
    tabKey
  );
}
