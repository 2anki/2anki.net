import { describe, expect, it, vi } from 'vitest';
import {
  ZIP_PHOTO_READS_PER_MONTH,
  ZIP_PHOTO_READS_PER_ZIP,
  ZipPhotoReadAllowance,
} from './zipPhotoReadAllowance';

const OWNER = { userId: 46, anonymousPassId: null };

function allowance(
  readsEarlierThisMonth: number,
  limits = { perZip: 3, perMonth: 10 }
) {
  let reserved = readsEarlierThisMonth;
  let reserveCalls = 0;
  const taken = new ZipPhotoReadAllowance(
    OWNER,
    async (perMonth) => {
      reserveCalls += 1;
      if (reserved >= perMonth) return null;
      reserved += 1;
      return {
        leftThisMonth: perMonth - reserved,
        release: async () => {
          reserved -= 1;
        },
      };
    },
    limits
  );
  return { taken, reserveCalls: () => reserveCalls };
}

async function takeTimes(taken: ZipPhotoReadAllowance, times: number) {
  const answers: boolean[] = [];
  for (let i = 0; i < times; i += 1) {
    answers.push((await taken.take()) != null);
  }
  return answers;
}

describe('ZipPhotoReadAllowance', () => {
  it('caps reads at 200 per zip and 2000 per month', () => {
    expect({
      perZip: ZIP_PHOTO_READS_PER_ZIP,
      perMonth: ZIP_PHOTO_READS_PER_MONTH,
    }).toEqual({ perZip: 200, perMonth: 2000 });
  });

  it('gives no notice when every photo fits', async () => {
    const { taken } = allowance(0);
    expect(await takeTimes(taken, 3)).toEqual([true, true, true]);
    expect(taken.notice()).toBeNull();
  });

  it('stops at the per-zip cap and says so', async () => {
    const { taken } = allowance(0);
    expect(await takeTimes(taken, 5)).toEqual([true, true, true, false, false]);
    expect(taken.notice()).toEqual({
      limit: 'zip',
      read: 3,
      notRead: 2,
      cap: 3,
    });
  });

  it('stops at the monthly cap counted from earlier uploads', async () => {
    const { taken } = allowance(8);
    expect(await takeTimes(taken, 4)).toEqual([true, true, false, false]);
    expect(taken.notice()).toEqual({
      limit: 'month',
      read: 2,
      notRead: 2,
      cap: 10,
    });
  });

  it('reads no photo once the month is already used up', async () => {
    const { taken } = allowance(12);
    expect(await takeTimes(taken, 2)).toEqual([false, false]);
    expect(taken.notice()).toEqual({
      limit: 'month',
      read: 0,
      notRead: 2,
      cap: 10,
    });
  });

  it('names the month when both caps land on the same photo', async () => {
    const { taken } = allowance(7);
    expect(await takeTimes(taken, 4)).toEqual([true, true, true, false]);
    expect(taken.notice()?.limit).toBe('month');
  });

  it('asks the month for no more reads once it says the month is used up', async () => {
    const { taken, reserveCalls } = allowance(8);
    await takeTimes(taken, 5);
    expect(reserveCalls()).toBe(2);
  });

  it('asks the month for no reads past the per-zip cap', async () => {
    const { taken, reserveCalls } = allowance(0);
    await takeTimes(taken, 5);
    expect(reserveCalls()).toBe(3);
  });

  it('refuses the rest of the zip once the monthly count fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let calls = 0;
    const taken = new ZipPhotoReadAllowance(
      OWNER,
      async () => {
        calls += 1;
        if (calls === 2) throw new Error('lock timeout');
        return { leftThisMonth: 5, release: async () => undefined };
      },
      { perZip: 3, perMonth: 10 }
    );

    expect(await takeTimes(taken, 3)).toEqual([true, false, false]);
    expect(calls).toBe(2);
    expect(taken.notice()).toEqual({
      limit: 'unavailable',
      read: 1,
      notRead: 2,
      cap: 10,
    });
    vi.restoreAllMocks();
  });

  it('gives a read back when the photo was not read after all', async () => {
    const { taken } = allowance(9);
    const read = await taken.take();
    await read?.giveBack();
    expect(await takeTimes(taken, 1)).toEqual([true]);
  });

  it('keeps going when giving a read back fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taken = new ZipPhotoReadAllowance(OWNER, async () => ({
      leftThisMonth: 5,
      release: async () => {
        throw new Error('connection reset');
      },
    }));

    await (await taken.take())?.giveBack();

    expect(warn).toHaveBeenCalledWith(
      '[zip-image-quiz] photo read reservation release failed',
      { name: 'Error' }
    );
    vi.restoreAllMocks();
  });

  it('carries the owner so each read is recorded against the uploader', () => {
    const { taken } = allowance(0);
    expect(taken.owner).toEqual(OWNER);
  });
});
