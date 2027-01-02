import { describe, expect, it } from 'vitest';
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
  let monthlyReads = 0;
  const taken = new ZipPhotoReadAllowance(
    OWNER,
    async () => {
      monthlyReads += 1;
      return readsEarlierThisMonth;
    },
    limits
  );
  return { taken, monthlyReads: () => monthlyReads };
}

async function takeTimes(taken: ZipPhotoReadAllowance, times: number) {
  const answers: boolean[] = [];
  for (let i = 0; i < times; i += 1) {
    answers.push(await taken.tryTake());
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

  it('counts earlier reads once per upload', async () => {
    const { taken, monthlyReads } = allowance(0);
    await takeTimes(taken, 5);
    expect(monthlyReads()).toBe(1);
  });

  it('carries the owner so each read is recorded against the uploader', () => {
    const { taken } = allowance(0);
    expect(taken.owner).toEqual(OWNER);
  });
});
