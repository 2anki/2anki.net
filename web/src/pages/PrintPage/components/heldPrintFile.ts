import {
  createHeldFileStore,
  heldFileStoreOnThisDevice,
  type HeldFileStore,
  type RecordStore,
} from '../../../lib/upload/heldFile';

export const HELD_PRINT_SIGNIN_KEY = '2anki-print-signin';

const RECORD_KEY = 'print-deck';

export function createHeldPrintFileStore(
  records: RecordStore,
  now: () => number = Date.now
): HeldFileStore {
  return createHeldFileStore(records, HELD_PRINT_SIGNIN_KEY, now);
}

let defaultStore: HeldFileStore | null = null;

export function getHeldPrintFileStore(): HeldFileStore {
  defaultStore ??= heldFileStoreOnThisDevice(RECORD_KEY, HELD_PRINT_SIGNIN_KEY);
  return defaultStore;
}
