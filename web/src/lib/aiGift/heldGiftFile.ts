import {
  createHeldFileStore,
  heldFileStoreOnThisDevice,
  memoryRecords,
  type HeldFileStore,
  type RecordStore,
} from '../upload/heldFile';

export const HELD_GIFT_SIGNUP_KEY = '2anki-ai-gift-signup';

const RECORD_KEY = 'ai-gift-file';

export function createHeldGiftFileStore(
  records: RecordStore,
  now: () => number = Date.now
): HeldFileStore {
  return createHeldFileStore(records, HELD_GIFT_SIGNUP_KEY, now);
}

export function createMemoryHeldGiftFileStore(
  now: () => number = Date.now
): HeldFileStore {
  return createHeldGiftFileStore(memoryRecords(true), now);
}

let defaultStore: HeldFileStore | null = null;

export function getHeldGiftFileStore(): HeldFileStore {
  defaultStore ??= heldFileStoreOnThisDevice(RECORD_KEY, HELD_GIFT_SIGNUP_KEY);
  return defaultStore;
}
