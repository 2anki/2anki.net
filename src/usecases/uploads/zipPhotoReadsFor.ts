import { getDatabase } from '../../data_layer';
import { createZipPhotoReadCounter } from '../../data_layer/createZipPhotoReadCounter';
import { startOfMonthUtc } from '../../lib/User/startOfMonthUtc';
import {
  ZIP_IMAGE_QUIZ_SURFACE,
  ZipPhotoReadAllowance,
  type ZipPhotoReadOwner,
} from '../../lib/zip/zipPhotoReadAllowance';
import { getEventsSink } from '../../services/events/eventsSinkInstance';

async function readsEarlierThisMonth(
  owner: ZipPhotoReadOwner,
  now: Date
): Promise<number> {
  if (owner.userId == null && owner.anonymousPassId == null) {
    return 0;
  }
  try {
    await getEventsSink().flushDurable();
    return await createZipPhotoReadCounter(getDatabase())(
      owner,
      ZIP_IMAGE_QUIZ_SURFACE,
      startOfMonthUtc(now)
    );
  } catch (countError) {
    console.warn('[zip-image-quiz] monthly photo read count failed', {
      name: countError instanceof Error ? countError.name : typeof countError,
    });
    return 0;
  }
}

export function zipPhotoReadsFor(
  owner: ZipPhotoReadOwner,
  now: () => Date = () => new Date()
): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(owner, () =>
    readsEarlierThisMonth(owner, now())
  );
}
