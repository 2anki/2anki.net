// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  HELD_FILE_TTL_MS,
  createHeldFileStore,
  forgetHeldFiles,
  heldFileStoreOnThisDevice,
  memoryRecords,
  setHeldFileRecordsForTests,
  sweepHeldFiles,
  type RecordStore,
} from './heldFile';

const TAB_KEY = '2anki-held-file-test';
const deck = () => new File(['deck'], 'Biology.apkg');

describe('a held file', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('goes back to the account that held it', async () => {
    const store = createHeldFileStore(memoryRecords(true), TAB_KEY);
    const kept = deck();
    await store.save([kept], 7);

    expect(await store.take(7)).toEqual([kept]);
  });

  it('is deleted instead of handed to another account in the same tab', async () => {
    const records = memoryRecords(true);
    const store = createHeldFileStore(records, TAB_KEY);
    await store.save([deck()], 7);

    expect(await store.take(8)).toBeNull();
    expect(await records.get()).toBeNull();
    expect(sessionStorage.getItem(TAB_KEY)).toBeNull();
  });

  it('is deleted instead of handed to a visitor who is no longer signed in', async () => {
    const records = memoryRecords(true);
    const store = createHeldFileStore(records, TAB_KEY);
    await store.save([deck()], 7);

    expect(await store.take(null)).toBeNull();
    expect(await records.get()).toBeNull();
  });

  it('held by a signed-out visitor goes to whichever account they sign in to', async () => {
    const store = createHeldFileStore(memoryRecords(true), TAB_KEY);
    const kept = deck();
    await store.save([kept], null);

    expect(await store.take(8)).toEqual([kept]);
  });

  it('stays gone when it is discarded while it is still being saved', async () => {
    const records = memoryRecords(true);
    const store = createHeldFileStore(records, TAB_KEY);

    const saving = store.save([deck()], null);
    const discarding = store.discard();
    await Promise.all([saving, discarding]);

    expect(await records.get()).toBeNull();
    expect(await store.take(null)).toBeNull();
  });

  it('is gone after clear, from any tab', async () => {
    const records = memoryRecords(true);
    const store = createHeldFileStore(records, TAB_KEY);
    await store.save([deck()], null);
    sessionStorage.removeItem(TAB_KEY);

    await store.clear();

    expect(await records.get()).toBeNull();
  });
});

describe('the files held on this device', () => {
  let records: Map<string, RecordStore>;

  beforeEach(() => {
    sessionStorage.clear();
    records = new Map();
    setHeldFileRecordsForTests((recordKey) => {
      const store = memoryRecords(true);
      records.set(recordKey, store);
      return store;
    });
  });

  afterEach(() => {
    setHeldFileRecordsForTests(null);
  });

  const heldRecords = () =>
    Promise.all([...records.values()].map((store) => store.get()));

  it('are all forgotten on logout, whichever tab held them', async () => {
    await heldFileStoreOnThisDevice('aiGift').save([deck()], null);
    await heldFileStoreOnThisDevice('print').save([deck()], 7);
    sessionStorage.clear();

    await forgetHeldFiles();

    expect(records.size).toBe(2);
    expect(await heldRecords()).toEqual([null, null]);
  });

  it('past their hour are swept, and fresh ones kept', async () => {
    const expired = {
      files: [deck()],
      savedAt: Date.now() - HELD_FILE_TTL_MS - 1,
      token: 'old',
      ownerId: null,
    };
    heldFileStoreOnThisDevice('aiGift');
    heldFileStoreOnThisDevice('print');
    const [giftRecords, printRecords] = [...records.values()];
    await giftRecords.put(expired);
    await printRecords.put({ ...expired, savedAt: Date.now() });

    await sweepHeldFiles();

    expect(await giftRecords.get()).toBeNull();
    expect(await printRecords.get()).not.toBeNull();
  });
});
