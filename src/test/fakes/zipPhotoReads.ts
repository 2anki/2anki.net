import {
  ZipPhotoReadAllowance,
  type ZipPhotoReadLimits,
  type ZipPhotoReadOwner,
} from '../../lib/zip/zipPhotoReadAllowance';

import type {
  ZipPhotoReadCountOwner,
  ZipPhotoReadCounter,
} from '../../data_layer/createZipPhotoReadCounter';

const NOBODY: ZipPhotoReadOwner = { userId: null, anonymousPassId: null };

export const zipPhotoReadEdge = {
  readsEarlierThisMonth: 0,
  failure: null as Error | null,
  counted: [] as Array<{
    owner: ZipPhotoReadCountOwner;
    surface: string;
    since: Date;
  }>,
};

export function resetZipPhotoReadEdge(): void {
  zipPhotoReadEdge.readsEarlierThisMonth = 0;
  zipPhotoReadEdge.failure = null;
  zipPhotoReadEdge.counted = [];
}

export function fakeZipPhotoReadCounterModule() {
  const counter: ZipPhotoReadCounter = async (owner, surface, since) => {
    zipPhotoReadEdge.counted.push({ owner, surface, since });
    if (zipPhotoReadEdge.failure != null) throw zipPhotoReadEdge.failure;
    return zipPhotoReadEdge.readsEarlierThisMonth;
  };
  return { createZipPhotoReadCounter: () => counter };
}

export function unlimitedZipPhotoReads(
  owner: ZipPhotoReadOwner = NOBODY
): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(owner, async () => 0, {
    perZip: Number.POSITIVE_INFINITY,
    perMonth: Number.POSITIVE_INFINITY,
  });
}

export function zipPhotoReadsCappedAt(
  limits: ZipPhotoReadLimits,
  readsEarlierThisMonth = 0,
  owner: ZipPhotoReadOwner = NOBODY
): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(
    owner,
    async () => readsEarlierThisMonth,
    limits
  );
}
