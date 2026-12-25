import { FreePhotoReadAllowance } from './FreePhotoReadAllowance';

function reserve(
  allowance: FreePhotoReadAllowance,
  subject: string | number,
  persisted = 0
) {
  return allowance.tryReserve(subject, () => Promise.resolve(persisted));
}

async function granted(
  allowance: FreePhotoReadAllowance,
  subject: string | number,
  persisted = 0
): Promise<boolean> {
  return (await reserve(allowance, subject, persisted)) != null;
}

describe('FreePhotoReadAllowance', () => {
  it('grants at most the limit to concurrent callers for one subject even while the persisted count lags', async () => {
    const allowance = new FreePhotoReadAllowance(3);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => granted(allowance, '42'))
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it('grants a freshly started process only the reads left after the persisted rows, while its own rows are still buffered', async () => {
    const limit = 5;
    const persistedBeforeRestart = 4;
    const restartedProcess = new FreePhotoReadAllowance(limit);

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        granted(restartedProcess, '42', persistedBeforeRestart)
      )
    );

    expect(results.filter(Boolean)).toHaveLength(
      limit - persistedBeforeRestart
    );
  });

  it('gives a fresh process its slot back on release without dropping the persisted rows', async () => {
    const restartedProcess = new FreePhotoReadAllowance(5);
    const reservation = await reserve(restartedProcess, '42', 4);

    reservation?.release();

    expect(await granted(restartedProcess, '42', 4)).toBe(true);
    expect(await granted(restartedProcess, '42', 4)).toBe(false);
  });

  it('keeps subjects apart', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    expect(await granted(allowance, '1')).toBe(true);
    expect(await granted(allowance, '2')).toBe(true);
    expect(await granted(allowance, '1')).toBe(false);
  });

  it('refuses once the persisted count from other processes reaches the limit', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    expect(await granted(allowance, '42', 2)).toBe(false);
  });

  it('does not add its own reads on top of persisted rows that already include them', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    expect(await granted(allowance, '42', 0)).toBe(true);
    expect(await granted(allowance, '42', 1)).toBe(true);
    expect(await granted(allowance, '42', 2)).toBe(false);
  });

  it('gives a released slot back to the subject', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    const reservation = await reserve(allowance, '42');
    reservation?.release();
    expect(await granted(allowance, '42')).toBe(true);
  });

  it('frees one slot however many times a reservation is released', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    const first = await reserve(allowance, '42');
    await reserve(allowance, '42');
    first?.release();
    first?.release();
    expect(await granted(allowance, '42')).toBe(true);
    expect(await granted(allowance, '42')).toBe(false);
  });

  it('does not free a slot of the new month when last month’s reservation is released', async () => {
    let now = new Date(2026, 11, 31, 23, 0);
    const allowance = new FreePhotoReadAllowance(1, () => now);
    const december = await reserve(allowance, '42');
    now = new Date(2027, 0, 1, 0, 30);
    expect(await granted(allowance, '42')).toBe(true);
    december?.release();
    expect(await granted(allowance, '42')).toBe(false);
  });

  it('starts a new month with a clean local count', async () => {
    let now = new Date(2026, 11, 31, 23, 0);
    const allowance = new FreePhotoReadAllowance(1, () => now);
    expect(await granted(allowance, '42')).toBe(true);
    now = new Date(2027, 0, 1, 0, 30);
    expect(await granted(allowance, '42')).toBe(true);
  });

  it('counts a numeric owner and its string form as one account', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    expect(await granted(allowance, 42)).toBe(true);
    expect(await granted(allowance, 42)).toBe(true);

    expect(await granted(allowance, '42')).toBe(false);
  });

  it('serializes a numeric owner and its string form behind one lock', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    const results = await Promise.all([
      granted(allowance, 42),
      granted(allowance, '42'),
      granted(allowance, 42),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('frees the shared slot when a numeric owner releases', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    const reservation = await reserve(allowance, 42);
    reservation?.release();

    expect(await granted(allowance, '42')).toBe(true);
  });

  it('releases the lock when the count fails, so the next caller is not stuck', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    await expect(
      allowance.tryReserve('42', () => Promise.reject(new Error('down')))
    ).rejects.toThrow(Error);
    expect(await granted(allowance, '42')).toBe(true);
  });
});
