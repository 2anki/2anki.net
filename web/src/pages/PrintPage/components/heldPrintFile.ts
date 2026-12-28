import {
  HELD_FILE_SURFACES,
  createHeldFileStore,
  heldFileStoreOnThisDevice,
  type HeldFileStore,
  type RecordStore,
} from '../../../lib/upload/heldFile';

export const HELD_PRINT_SIGNIN_KEY = HELD_FILE_SURFACES.print.tabKey;

export function createHeldPrintFileStore(
  records: RecordStore,
  now: () => number = Date.now
): HeldFileStore {
  return createHeldFileStore(records, HELD_PRINT_SIGNIN_KEY, now);
}

export function getHeldPrintFileStore(): HeldFileStore {
  return heldFileStoreOnThisDevice('print');
}
