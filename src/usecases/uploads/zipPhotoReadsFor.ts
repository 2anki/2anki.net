import { getDatabase } from '../../data_layer';
import {
  createZipPhotoReadReservations,
  type ZipPhotoReadReservationStore,
} from '../../data_layer/createZipPhotoReadReservations';
import { startOfMonthUtc } from '../../lib/User/startOfMonthUtc';
import {
  ZIP_IMAGE_QUIZ_SURFACE,
  ZipPhotoReadAllowance,
  type ZipPhotoReadOwner,
  type ZipPhotoReadReservation,
} from '../../lib/zip/zipPhotoReadAllowance';

const UNOWNED_READ: ZipPhotoReadReservation = {
  leftThisMonth: Number.POSITIVE_INFINITY,
  release: async () => undefined,
};

async function reserveThisMonth(
  reservations: ZipPhotoReadReservationStore,
  owner: ZipPhotoReadOwner,
  since: Date,
  perMonth: number
): Promise<ZipPhotoReadReservation | null> {
  const reserved = await reservations.withOwnerLock(owner, async (ledger) => {
    const earlier = await ledger.reservedSince(ZIP_IMAGE_QUIZ_SURFACE, since);
    if (earlier >= perMonth) {
      return null;
    }
    return {
      id: await ledger.reserve(ZIP_IMAGE_QUIZ_SURFACE),
      left: perMonth - earlier - 1,
    };
  });
  if (reserved == null) {
    return null;
  }
  return {
    leftThisMonth: reserved.left,
    release: () => reservations.release(reserved.id),
  };
}

export function zipPhotoReadsFor(
  owner: ZipPhotoReadOwner,
  now: () => Date = () => new Date(),
  reservations: () => ZipPhotoReadReservationStore = () =>
    createZipPhotoReadReservations(getDatabase())
): ZipPhotoReadAllowance {
  return new ZipPhotoReadAllowance(owner, async (perMonth) => {
    if (owner.userId == null && owner.anonymousPassId == null) {
      return UNOWNED_READ;
    }
    return reserveThisMonth(
      reservations(),
      owner,
      startOfMonthUtc(now()),
      perMonth
    );
  });
}
