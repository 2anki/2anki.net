import { vi } from 'vitest';

import { backfillDisposableEmail, type BackfillStore } from './backfill';

function storeWith(accounts: Array<{ id: number; email: string }>) {
  const flagged: number[] = [];
  const store: BackfillStore = {
    listUnflaggedAccounts: vi.fn(async (afterId: number, limit: number) =>
      accounts.filter((account) => account.id > afterId).slice(0, limit)
    ),
    flagDisposableEmail: vi.fn(async (ids: number[]) => {
      flagged.push(...ids);
      return ids.length;
    }),
  };
  return { store, flagged };
}

const ACCOUNTS = [
  { id: 1, email: 'one@yopmail.com' },
  { id: 2, email: 'two@school.example' },
  { id: 3, email: 'three@rotated.example' },
  { id: 4, email: 'four@yopmail.com' },
  { id: 5, email: 'alias@duck.com' },
];

function screen() {
  return vi.fn(async (email: string) =>
    /@(yopmail\.com|rotated\.example)$/.test(email)
  );
}

describe('backfillDisposableEmail', () => {
  it('counts what it would flag and writes nothing on a dry run', async () => {
    const { store, flagged } = storeWith(ACCOUNTS);

    const result = await backfillDisposableEmail(store, {
      write: false,
      batchSize: 2,
      screen: screen(),
    });

    expect(result).toEqual({ scanned: 5, flagged: 3, written: 0 });
    expect(flagged).toEqual([]);
    expect(store.flagDisposableEmail).not.toHaveBeenCalled();
  });

  it('flags the matching accounts batch by batch when asked to write', async () => {
    const { store, flagged } = storeWith(ACCOUNTS);

    const result = await backfillDisposableEmail(store, {
      write: true,
      batchSize: 2,
      screen: screen(),
    });

    expect(result).toEqual({ scanned: 5, flagged: 3, written: 3 });
    expect(flagged).toEqual([1, 3, 4]);
  });

  it('screens each domain once', async () => {
    const { store } = storeWith(ACCOUNTS);
    const screenOnce = screen();

    await backfillDisposableEmail(store, {
      write: false,
      batchSize: 10,
      screen: screenOnce,
    });

    expect(screenOnce).toHaveBeenCalledTimes(4);
  });
});
