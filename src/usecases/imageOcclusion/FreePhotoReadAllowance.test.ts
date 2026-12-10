import { FreePhotoReadAllowance } from './FreePhotoReadAllowance';

describe('FreePhotoReadAllowance', () => {
  it('grants at most the limit to concurrent callers for one subject even while the persisted count lags', async () => {
    const allowance = new FreePhotoReadAllowance(3);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        allowance.tryReserve('42', () => Promise.resolve(0))
      )
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it('keeps subjects apart', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    expect(await allowance.tryReserve('1', () => Promise.resolve(0))).toBe(
      true
    );
    expect(await allowance.tryReserve('2', () => Promise.resolve(0))).toBe(
      true
    );
    expect(await allowance.tryReserve('1', () => Promise.resolve(0))).toBe(
      false
    );
  });

  it('refuses once the persisted count from other processes reaches the limit', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    expect(await allowance.tryReserve('42', () => Promise.resolve(2))).toBe(
      false
    );
  });

  it('does not add its own reads on top of persisted rows that already include them', async () => {
    const allowance = new FreePhotoReadAllowance(2);
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      true
    );
    expect(await allowance.tryReserve('42', () => Promise.resolve(1))).toBe(
      true
    );
    expect(await allowance.tryReserve('42', () => Promise.resolve(2))).toBe(
      false
    );
  });

  it('gives a released slot back to the subject', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    await allowance.tryReserve('42', () => Promise.resolve(0));
    allowance.release('42');
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      true
    );
  });

  it('never lets a release lift the subject above the limit', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    allowance.release('42');
    await allowance.tryReserve('42', () => Promise.resolve(0));
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      false
    );
  });

  it('starts a new month with a clean local count', async () => {
    let now = new Date(2026, 11, 31, 23, 0);
    const allowance = new FreePhotoReadAllowance(1, () => now);
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      true
    );
    now = new Date(2027, 0, 1, 0, 30);
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      true
    );
  });

  it('releases the lock when the count fails, so the next caller is not stuck', async () => {
    const allowance = new FreePhotoReadAllowance(1);
    await expect(
      allowance.tryReserve('42', () => Promise.reject(new Error('down')))
    ).rejects.toThrow(Error);
    expect(await allowance.tryReserve('42', () => Promise.resolve(0))).toBe(
      true
    );
  });
});
