import { vi } from 'vitest';

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createZipPhotoReadReservations', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadReservationsModule()
);

import { zipPhotoReadsFor } from './zipPhotoReadsFor';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';
import type { ZipPhotoReadAllowance } from '../../lib/zip/zipPhotoReadAllowance';

const MID_JANUARY = () => new Date('2027-01-19T15:30:00Z');
const ACCOUNT = { userId: 7, anonymousPassId: null };

async function takeTwice(reads: ZipPhotoReadAllowance) {
  return [(await reads.take()) != null, (await reads.take()) != null];
}

describe('zipPhotoReadsFor', () => {
  beforeEach(() => {
    resetZipPhotoReadEdge();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts the month from the 1st for a signed-in uploader', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 1999;
    const reads = zipPhotoReadsFor(ACCOUNT, MID_JANUARY);

    expect(await takeTwice(reads)).toEqual([true, false]);
    expect(zipPhotoReadEdge.counted).toEqual([
      {
        owner: ACCOUNT,
        surface: 'zip_image_quiz',
        since: new Date('2027-01-01T00:00:00Z'),
      },
    ]);
    expect(zipPhotoReadEdge.reserved).toEqual([
      { id: '1', owner: ACCOUNT, surface: 'zip_image_quiz' },
    ]);
  });

  it('holds the month cap across two uploads read at the same time', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 1998;
    const first = zipPhotoReadsFor(ACCOUNT, MID_JANUARY);
    const second = zipPhotoReadsFor(ACCOUNT, MID_JANUARY);

    const taken = await Promise.all(
      [first, second, first, second].map((reads) => reads.take())
    );

    expect(taken.filter((read) => read != null)).toHaveLength(2);
    expect(zipPhotoReadEdge.reserved).toHaveLength(2);
  });

  it('gives a read back to the month when the photo was not read', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 1999;
    const first = zipPhotoReadsFor(ACCOUNT, MID_JANUARY);

    await (await first.take())?.giveBack();

    const second = zipPhotoReadsFor(ACCOUNT, MID_JANUARY);
    expect((await second.take()) != null).toBe(true);
    expect(zipPhotoReadEdge.released).toEqual(['1']);
  });

  it('reads no count when nobody owns the upload', async () => {
    const reads = zipPhotoReadsFor(
      { userId: null, anonymousPassId: null },
      MID_JANUARY
    );

    expect((await reads.take()) != null).toBe(true);
    expect(zipPhotoReadEdge.counted).toEqual([]);
  });

  it('refuses every read in the zip when the monthly count fails, and says why', async () => {
    zipPhotoReadEdge.failure = new Error('connection refused');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const reads = zipPhotoReadsFor(
      { userId: null, anonymousPassId: 31 },
      MID_JANUARY
    );

    expect(await takeTwice(reads)).toEqual([false, false]);
    expect(reads.notice()).toEqual({
      limit: 'unavailable',
      read: 0,
      notRead: 2,
      cap: 2000,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[zip-image-quiz] monthly photo read count failed',
      { name: 'Error' }
    );
  });
});
