import type { Knex } from 'knex';
import { withServerMarker } from '../lib/events/serverEventProps';
import { ADVISORY_LOCK_NAMESPACES } from './JobLockRepository';

export const ZIP_PHOTO_READ_RESERVED = 'zip_photo_read_reserved';
export const ZIP_PHOTO_READ_LOCK_TIMEOUT = '2s';
export const ZIP_PHOTO_READ_STATEMENT_TIMEOUT = '5s';

export interface ZipPhotoReadReservationOwner {
  userId: number | null;
  anonymousPassId: number | null;
  requestId?: string;
}

export interface ZipPhotoReadLedger {
  reservedSince(surface: string, since: Date): Promise<number>;
  reserve(surface: string): Promise<string>;
}

export interface ZipPhotoReadReservationStore {
  withOwnerLock<T>(
    owner: ZipPhotoReadReservationOwner,
    run: (ledger: ZipPhotoReadLedger) => Promise<T>
  ): Promise<T>;
  release(reservationId: string): Promise<void>;
}

function ownerColumn(owner: ZipPhotoReadReservationOwner) {
  return owner.userId == null
    ? { column: 'anonymous_pass_id', id: owner.anonymousPassId }
    : { column: 'user_id', id: owner.userId };
}

export function buildZipPhotoReadLock(
  db: Knex,
  owner: ZipPhotoReadReservationOwner
): Knex.Raw {
  const namespace =
    owner.userId == null
      ? ADVISORY_LOCK_NAMESPACES.zipPhotoReadsPass
      : ADVISORY_LOCK_NAMESPACES.zipPhotoReadsAccount;
  return db.raw('select pg_advisory_xact_lock(?, ?)', [
    namespace,
    ownerColumn(owner).id,
  ]);
}

export function buildZipPhotoReadTimeouts(db: Knex): Knex.Raw[] {
  return [
    db.raw(`set local lock_timeout = '${ZIP_PHOTO_READ_LOCK_TIMEOUT}'`),
    db.raw(
      `set local statement_timeout = '${ZIP_PHOTO_READ_STATEMENT_TIMEOUT}'`
    ),
  ];
}

export function buildZipPhotoReadCountQuery(
  db: Knex,
  owner: ZipPhotoReadReservationOwner,
  surface: string,
  since: Date
): Knex.QueryBuilder {
  const { column, id } = ownerColumn(owner);
  return db('events')
    .where(column, id)
    .where('name', ZIP_PHOTO_READ_RESERVED)
    .where('created_at', '>=', since)
    .whereRaw("props->>'surface' = ?", [surface])
    .whereRaw("props->>'server_marker' = 'true'")
    .count('* as count');
}

export function buildZipPhotoReadReservationInsert(
  db: Knex,
  owner: ZipPhotoReadReservationOwner,
  surface: string
): Knex.QueryBuilder {
  return db('events')
    .insert({
      name: ZIP_PHOTO_READ_RESERVED,
      user_id: owner.userId,
      anonymous_pass_id: owner.userId == null ? owner.anonymousPassId : null,
      props: withServerMarker({
        surface,
        request_id: owner.requestId ?? null,
      }),
    })
    .returning('id');
}

function ledgerOn(
  trx: Knex,
  owner: ZipPhotoReadReservationOwner
): ZipPhotoReadLedger {
  return {
    reservedSince: async (surface, since) => {
      const row = (await buildZipPhotoReadCountQuery(
        trx,
        owner,
        surface,
        since
      ).first()) as { count: number | string } | undefined;
      return Number(row?.count ?? 0);
    },
    reserve: async (surface) => {
      const [row] = (await buildZipPhotoReadReservationInsert(
        trx,
        owner,
        surface
      )) as Array<{ id: number | string }>;
      return String(row.id);
    },
  };
}

// The lock is transaction scoped: it is held from the count through the
// insert and released on commit, rollback, a timeout or a dropped connection.
// Every upload by one owner takes the same lock, so two uploads read at the
// same time each count the reads the other has already reserved.
export function createZipPhotoReadReservations(
  db: Knex
): ZipPhotoReadReservationStore {
  return {
    withOwnerLock: (owner, run) =>
      db.transaction(async (trx) => {
        for (const timeout of buildZipPhotoReadTimeouts(trx)) {
          await timeout;
        }
        await buildZipPhotoReadLock(trx, owner);
        return run(ledgerOn(trx, owner));
      }),
    release: async (reservationId) => {
      await db('events')
        .where({ id: reservationId, name: ZIP_PHOTO_READ_RESERVED })
        .del();
    },
  };
}
