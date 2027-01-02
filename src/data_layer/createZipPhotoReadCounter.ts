import type { Knex } from 'knex';

export interface ZipPhotoReadCountOwner {
  userId: number | null;
  anonymousPassId: number | null;
}

export type ZipPhotoReadCounter = (
  owner: ZipPhotoReadCountOwner,
  surface: string,
  since: Date
) => Promise<number>;

export function buildZipPhotoReadCountQuery(
  db: Knex,
  owner: ZipPhotoReadCountOwner,
  surface: string,
  since: Date
): Knex.QueryBuilder {
  const byOwner =
    owner.userId == null
      ? db('events').where('anonymous_pass_id', owner.anonymousPassId)
      : db('events').where('user_id', owner.userId);
  return byOwner
    .where('name', 'ai_usage_recorded')
    .where('created_at', '>=', since)
    .whereRaw("props->>'surface' = ?", [surface])
    .count('* as count');
}

export function createZipPhotoReadCounter(db: Knex): ZipPhotoReadCounter {
  return async (owner, surface, since) => {
    const row = (await buildZipPhotoReadCountQuery(
      db,
      owner,
      surface,
      since
    ).first()) as { count: number | string } | undefined;
    return Number(row?.count ?? 0);
  };
}
