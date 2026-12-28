import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from './api';
import { Backend } from './Backend';
import { SignOutEverywhereFailedError } from '../errors/SignOutEverywhereFailedError';
import {
  heldFileStoreOnThisDevice,
  memoryRecords,
  setHeldFileRecordsForTests,
  type RecordStore,
} from '../upload/heldFile';

vi.mock('./api', () => ({
  del: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  redirectToLogin: vi.fn(),
}));

function serverAnswer(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
  } as unknown as Response;
}

// A failed "log out everywhere" leaves the user signed in on this device, so
// the held deck stays on purpose; the owner check is what keeps it from
// another account.
describe('Backend.logoutEverywhere when the server does not sign out', () => {
  let records: RecordStore;

  beforeEach(() => {
    records = memoryRecords(true);
    setHeldFileRecordsForTests(() => records);
    const tab = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => tab.set(key, value),
      removeItem: (key: string) => tab.delete(key),
      clear: () => tab.clear(),
    });
    vi.stubGlobal('location', { href: '' });
  });

  afterEach(() => {
    setHeldFileRecordsForTests(null);
    vi.unstubAllGlobals();
    vi.mocked(api.post).mockReset();
  });

  it.each([
    ['already signed out (401)', 401],
    ['a server error (500)', 500],
  ])(
    'keeps the held deck on %s and never hands it to another account',
    async (_label, status) => {
      await heldFileStoreOnThisDevice('print').save(
        [new File(['deck'], 'Biology.apkg')],
        7
      );
      vi.mocked(api.post).mockResolvedValue(serverAnswer(status));

      await expect(new Backend().logoutEverywhere()).rejects.toBeInstanceOf(
        SignOutEverywhereFailedError
      );
      expect((await records.get())?.ownerId).toBe(7);

      expect(await heldFileStoreOnThisDevice('print').take(8)).toBeNull();
      expect(await records.get()).toBeNull();
    }
  );
});
