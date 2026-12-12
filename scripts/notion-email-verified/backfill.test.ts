import { vi } from 'vitest';

import {
  backfillNotionEmailVerified,
  type NotionProvenAddressStore,
} from './backfill';

function storeWith(provenIds: number[]) {
  const confirmed = new Set<number>();
  const store: NotionProvenAddressStore = {
    listNotionProvenAccounts: vi.fn(async (afterId: number, limit: number) =>
      provenIds
        .filter((id) => id > afterId && !confirmed.has(id))
        .slice(0, limit)
    ),
    confirmNotionProvenAccounts: vi.fn(async (ids: number[]) => {
      const fresh = ids.filter((id) => !confirmed.has(id));
      for (const id of fresh) confirmed.add(id);
      return fresh.length;
    }),
  };
  return { store, confirmed };
}

describe('backfillNotionEmailVerified', () => {
  it('counts the accounts it would confirm and writes nothing on a dry run', async () => {
    const { store, confirmed } = storeWith([2, 5, 9]);

    const result = await backfillNotionEmailVerified(store, {
      write: false,
      batchSize: 2,
    });

    expect(result).toEqual({ matched: 3, written: 0 });
    expect(confirmed.size).toBe(0);
    expect(store.confirmNotionProvenAccounts).not.toHaveBeenCalled();
  });

  it('confirms the matching accounts batch by batch when asked to write', async () => {
    const { store, confirmed } = storeWith([2, 5, 9]);

    const result = await backfillNotionEmailVerified(store, {
      write: true,
      batchSize: 2,
    });

    expect(result).toEqual({ matched: 3, written: 3 });
    expect([...confirmed]).toEqual([2, 5, 9]);
    expect(store.confirmNotionProvenAccounts).toHaveBeenNthCalledWith(
      1,
      [2, 5]
    );
    expect(store.confirmNotionProvenAccounts).toHaveBeenNthCalledWith(2, [9]);
  });

  it('finds nothing left on a second write run', async () => {
    const { store } = storeWith([2, 5, 9]);
    await backfillNotionEmailVerified(store, { write: true, batchSize: 2 });

    const again = await backfillNotionEmailVerified(store, {
      write: true,
      batchSize: 2,
    });

    expect(again).toEqual({ matched: 0, written: 0 });
  });
});
