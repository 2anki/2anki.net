import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HELD_PRINT_SIGNIN_KEY,
  createHeldPrintFileStore,
  getHeldPrintFileStore,
} from './heldPrintFile';
import { HELD_FILE_TTL_MS, memoryRecords } from '../../../lib/upload/heldFile';
import {
  HELD_GIFT_SIGNUP_KEY,
  getHeldGiftFileStore,
} from '../../../lib/aiGift/heldGiftFile';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const deck = () => new File(['deck'], 'Biology.apkg');

describe('the deck held on Print while the visitor signs in', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', memoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands the deck back once, in the tab that picked it', async () => {
    const store = createHeldPrintFileStore(memoryRecords(true));
    const kept = deck();

    expect(await store.save([kept])).toBe(true);

    expect(await store.take()).toEqual([kept]);
    expect(await store.take()).toBeNull();
  });

  it('marks the tab under its own key, apart from the AI gift', async () => {
    const store = createHeldPrintFileStore(memoryRecords(true));

    await store.save([deck()]);

    expect(sessionStorage.getItem(HELD_PRINT_SIGNIN_KEY)).not.toBeNull();
    expect(sessionStorage.getItem(HELD_GIFT_SIGNUP_KEY)).toBeNull();
  });

  it('never hands the deck to another tab', async () => {
    const store = createHeldPrintFileStore(memoryRecords(true));
    await store.save([deck()]);

    sessionStorage.removeItem(HELD_PRINT_SIGNIN_KEY);

    expect(await store.take()).toBeNull();
  });

  it('deletes a deck kept for more than an hour instead of handing it back', async () => {
    let now = 0;
    const records = memoryRecords(true);
    const store = createHeldPrintFileStore(records, () => now);
    await store.save([deck()]);
    now = HELD_FILE_TTL_MS + 1;

    expect(await store.take()).toBeNull();
    expect(await records.get()).toBeNull();
  });

  it('forgets a deck the visitor cancelled', async () => {
    const store = createHeldPrintFileStore(memoryRecords(true));
    await store.save([deck()]);

    await store.discard();

    expect(await store.take()).toBeNull();
  });

  it('says it could not keep the deck when the browser store would not survive the page load', async () => {
    const store = createHeldPrintFileStore(memoryRecords(false));

    expect(await store.save([deck()])).toBe(false);
  });

  it('keeps its own store, separate from the AI gift one', () => {
    expect(getHeldPrintFileStore()).toBe(getHeldPrintFileStore());
    expect(getHeldPrintFileStore()).not.toBe(getHeldGiftFileStore());
  });
});
