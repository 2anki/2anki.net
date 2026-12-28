import {
  HELD_FILE_SURFACES,
  createHeldFileStore,
  heldFileStoreOnThisDevice,
  memoryRecords,
  type HeldFileStore,
  type RecordStore,
} from '../upload/heldFile';

export const HELD_GIFT_SIGNUP_KEY = HELD_FILE_SURFACES.aiGift.tabKey;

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

export function getHeldGiftFileStore(): HeldFileStore {
  return heldFileStoreOnThisDevice('aiGift');
}
