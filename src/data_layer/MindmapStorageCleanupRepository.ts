import { Knex } from 'knex';

import { MindmapsId } from './public/Mindmaps';
import { UsersId } from './public/Users';

export const MINDMAP_STORAGE_CLEANUPS_TABLE = 'mindmap_storage_cleanups';

export interface PendingMindmapStorageCleanup {
  mindmapId: MindmapsId;
  userId: UsersId;
}

export interface QueuedMindmapStorageCleanup extends PendingMindmapStorageCleanup {
  objectKey: string | null;
}

export interface PendingCleanupQuery {
  limit: number;
  maxAttempts: number;
  removedBefore: Date;
  imagesPerAccount: number;
}

export interface MindmapStorageCleanupRepositoryInterface {
  listPending(
    query: PendingCleanupQuery
  ): Promise<QueuedMindmapStorageCleanup[]>;
  complete(mindmapId: MindmapsId): Promise<void>;
  recordFailedAttempt(mindmapId: MindmapsId, at: Date): Promise<number>;
  completeObject(objectKey: string): Promise<void>;
  recordFailedObjectAttempt(objectKey: string, at: Date): Promise<number>;
  isObjectReferenced(objectKey: string): Promise<boolean>;
}

export class MindmapStorageCleanupRepository implements MindmapStorageCleanupRepositoryInterface {
  constructor(private readonly database: Knex) {}

  async listPending(
    query: PendingCleanupQuery
  ): Promise<QueuedMindmapStorageCleanup[]> {
    const rows: {
      mindmap_id: string;
      user_id: number;
      object_key: string | null;
    }[] = await this.database
      .from(this.rankedRetryable(query).as('ranked'))
      .select('mindmap_id', 'user_id', 'object_key')
      .where((qb) =>
        qb
          .whereNull('object_key')
          .orWhere('account_rank', '<=', query.imagesPerAccount)
      )
      .orderByRaw('?? is not null', ['object_key'])
      .orderBy([
        { column: 'attempts', order: 'asc' },
        { column: 'id', order: 'asc' },
      ])
      .limit(query.limit);
    return rows.map((row) => ({
      mindmapId: row.mindmap_id as MindmapsId,
      userId: row.user_id as UsersId,
      objectKey: row.object_key,
    }));
  }

  async complete(mindmapId: MindmapsId): Promise<void> {
    await this.database(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .where({ mindmap_id: mindmapId })
      .del();
  }

  async recordFailedAttempt(mindmapId: MindmapsId, at: Date): Promise<number> {
    const rows: { attempts: number }[] = await this.database(
      MINDMAP_STORAGE_CLEANUPS_TABLE
    )
      .where({ mindmap_id: mindmapId })
      .whereNull('object_key')
      .update(this.failedAttempt(at))
      .returning('attempts');
    return rows[0]?.attempts ?? 0;
  }

  async completeObject(objectKey: string): Promise<void> {
    await this.database(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .where({ object_key: objectKey })
      .del();
  }

  async recordFailedObjectAttempt(
    objectKey: string,
    at: Date
  ): Promise<number> {
    const rows: { attempts: number }[] = await this.database(
      MINDMAP_STORAGE_CLEANUPS_TABLE
    )
      .where({ object_key: objectKey })
      .update(this.failedAttempt(at))
      .returning('attempts');
    return rows[0]?.attempts ?? 0;
  }

  async isObjectReferenced(objectKey: string): Promise<boolean> {
    const row = await this.database('mindmaps')
      .select(this.database.raw('1 as referenced'))
      .whereRaw('strpos(??::text, ?) > 0', ['data', objectKey])
      .first();
    return row != null;
  }

  private rankedRetryable(query: PendingCleanupQuery) {
    return this.database(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .select(
        'mindmap_id',
        'user_id',
        'object_key',
        'attempts',
        'id',
        this.database.raw(
          'row_number() over (partition by ??, ?? is null order by ?? asc, ?? asc) as ??',
          ['user_id', 'object_key', 'attempts', 'id', 'account_rank']
        )
      )
      .where('attempts', '<', query.maxAttempts)
      .andWhere((qb) =>
        qb
          .whereNull('object_key')
          .orWhere('created_at', '<=', query.removedBefore)
      );
  }

  private failedAttempt(at: Date) {
    return {
      attempts: this.database.raw('?? + 1', ['attempts']),
      last_attempt_at: at,
    };
  }
}
