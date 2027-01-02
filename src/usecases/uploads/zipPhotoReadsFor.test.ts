import { vi } from 'vitest';

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../../data_layer/createZipPhotoReadCounter', async () =>
  (
    await import('../../test/fakes/zipPhotoReads')
  ).fakeZipPhotoReadCounterModule()
);

import { zipPhotoReadsFor } from './zipPhotoReadsFor';
import {
  resetZipPhotoReadEdge,
  zipPhotoReadEdge,
} from '../../test/fakes/zipPhotoReads';

const MID_JANUARY = () => new Date('2027-01-19T15:30:00Z');

describe('zipPhotoReadsFor', () => {
  beforeEach(() => {
    resetZipPhotoReadEdge();
  });

  it('counts the month from the 1st for a signed-in uploader', async () => {
    zipPhotoReadEdge.readsEarlierThisMonth = 1999;
    const reads = zipPhotoReadsFor(
      { userId: 7, anonymousPassId: null },
      MID_JANUARY
    );

    expect([await reads.tryTake(), await reads.tryTake()]).toEqual([
      true,
      false,
    ]);
    expect(zipPhotoReadEdge.counted).toEqual([
      {
        owner: { userId: 7, anonymousPassId: null },
        surface: 'zip_image_quiz',
        since: new Date('2027-01-01T00:00:00Z'),
      },
    ]);
  });

  it('reads no count when nobody owns the upload', async () => {
    const reads = zipPhotoReadsFor(
      { userId: null, anonymousPassId: null },
      MID_JANUARY
    );

    expect(await reads.tryTake()).toBe(true);
    expect(zipPhotoReadEdge.counted).toEqual([]);
  });

  it('keeps reading under the per-zip cap when the monthly count fails', async () => {
    zipPhotoReadEdge.failure = new Error('connection refused');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const reads = zipPhotoReadsFor(
      { userId: null, anonymousPassId: 31 },
      MID_JANUARY
    );

    expect(await reads.tryTake()).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      '[zip-image-quiz] monthly photo read count failed',
      { name: 'Error' }
    );
    warn.mockRestore();
  });
});
