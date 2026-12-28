import { Knex } from 'knex';

import { MindmapsId } from './public/Mindmaps';
import { UsersId } from './public/Users';

export const MINDMAP_STORAGE_CLEANUPS_TABLE = 'mindmap_storage_cleanups';

export interface PendingMindmapStorageCleanup {
  mindmapId: MindmapsId;
  userId: UsersId;
}

export interface MindmapStorageCleanupRepositoryInterface {
  listPending(limit: number): Promise<PendingMindmapStorageCleanup[]>;
  complete(mindmapId: MindmapsId): Promise<void>;
  recordFailedAttempt(mindmapId: MindmapsId, at: Date): Promise<void>;
}

export class MindmapStorageCleanupRepository implements MindmapStorageCleanupRepositoryInterface {
  constructor(private readonly database: Knex) {}

  async listPending(limit: number): Promise<PendingMindmapStorageCleanup[]> {
    const rows: { mindmap_id: string; user_id: number }[] = await this.database(
      MINDMAP_STORAGE_CLEANUPS_TABLE
    )
      .select('mindmap_id', 'user_id')
      .orderBy([
        { column: 'attempts', order: 'asc' },
        { column: 'id', order: 'asc' },
      ])
      .limit(limit);
    return rows.map((row) => ({
      mindmapId: row.mindmap_id as MindmapsId,
      userId: row.user_id as UsersId,
    }));
  }

  async complete(mindmapId: MindmapsId): Promise<void> {
    await this.database(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .where({ mindmap_id: mindmapId })
      .del();
  }

  async recordFailedAttempt(mindmapId: MindmapsId, at: Date): Promise<void> {
    await this.database(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .where({ mindmap_id: mindmapId })
      .update({
        attempts: this.database.raw('?? + 1', ['attempts']),
        last_attempt_at: at,
      });
  }
}
