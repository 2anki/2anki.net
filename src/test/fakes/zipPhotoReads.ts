import {
  ZipPhotoReadAllowance,
  type ZipPhotoReadLimits,
  type ZipPhotoReadOwner,
} from '../../lib/zip/zipPhotoReadAllowance';

import type {
  ZipPhotoReadReservationOwner,
  ZipPhotoReadReservationStore,
} from '../../data_layer/createZipPhotoReadReservations';

const NOBODY: ZipPhotoReadOwner = { userId: null, anonymousPassId: null };

interface FakeReservation {
  id: string;
  owner: ZipPhotoReadReservationOwner;
  surface: string;
}

export const zipPhotoReadEdge = {
  readsEarlierThisMonth: 0,
  failure: null as Error | null,
  counted: [] as Array<{
    owner: ZipPhotoReadReservationOwner;
    surface: string;
    since: Date;
  }>,
  reserved: [] as FakeReservation[],
  released: [] as string[],
};

export function resetZipPhotoReadEdge(): void {
  zipPhotoReadEdge.readsEarlierThisMonth = 0;
  zipPhotoReadEdge.failure = null;
  zipPhotoReadEdge.counted = [];
  zipPhotoReadEdge.reserved = [];
  zipPhotoReadEdge.released = [];
}

function liveReservations(): FakeReservation[] {
  return zipPhotoReadEdge.reserved.filter(
    (row) => !zipPhotoReadEdge.released.includes(row.id)
  );
}

function fakeStore(): ZipPhotoReadReservationStore {
  let lockHeld: Promise<unknown> = Promise.resolve();
  return {
    withOwnerLock: (owner, run) => {
      const turn = lockHeld.then(async () => {
        if (zipPhotoReadEdge.failure != null) throw zipPhotoReadEdge.failure;
        return run({
          reservedSince: async (surface, since) => {
            zipPhotoReadEdge.counted.push({ owner, surface, since });
            return (
              zipPhotoReadEdge.readsEarlierThisMonth + liveReservations().length
            );
          },
          reserve: async (surface) => {
            const id = String(zipPhotoReadEdge.reserved.length + 1);
            zipPhotoReadEdge.reserved.push({ id, owner, surface });
            return id;
          },
        });
      });
      lockHeld = turn.catch(() => undefined);
      return turn;
    },
    release: async (reservationId) => {
      zipPhotoReadEdge.released.push(reservationId);
    },
  };
}

export function fakeZipPhotoReadReservationsModule() {
  const store = fakeStore();
  return { createZipPhotoReadReservations: () => store };
}

function inMemoryReads(
  owner: ZipPhotoReadOwner,
  limits: ZipPhotoReadLimits,
  readsEarlierThisMonth: number
): ZipPhotoReadAllowance {
  let reserved = readsEarlierThisMonth;
  return new ZipPhotoReadAllowance(
    owner,
    async (perMonth) => {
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
}

export function unlimitedZipPhotoReads(
  owner: ZipPhotoReadOwner = NOBODY
): ZipPhotoReadAllowance {
  return inMemoryReads(
    owner,
    {
      perZip: Number.POSITIVE_INFINITY,
      perMonth: Number.POSITIVE_INFINITY,
    },
    0
  );
}

export function zipPhotoReadsCappedAt(
  limits: ZipPhotoReadLimits,
  readsEarlierThisMonth = 0,
  owner: ZipPhotoReadOwner = NOBODY
): ZipPhotoReadAllowance {
  return inMemoryReads(owner, limits, readsEarlierThisMonth);
}
