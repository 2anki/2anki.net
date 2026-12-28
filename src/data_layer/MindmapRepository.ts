import { Knex } from 'knex';

import Mindmaps, { MindmapsId, MindmapsInitializer } from './public/Mindmaps';
import { UsersId } from './public/Users';
import { MINDMAP_STORAGE_CLEANUPS_TABLE } from './MindmapStorageCleanupRepository';

const TABLE = 'mindmaps';

export const MAX_QUEUED_IMAGES_PER_MAP = 250;

function imageFolder(userId: UsersId, mapId: MindmapsId): string {
  return `mindmaps/${userId}/${mapId}/`;
}

function imageUrlOf(node: unknown): unknown {
  if (node == null || typeof node !== 'object') return null;
  const { image } = node as { image?: unknown };
  if (image == null || typeof image !== 'object') return null;
  return (image as { url?: unknown }).url;
}

function storedImageKeys(data: unknown, folder: string): string[] {
  const nodes =
    data != null && typeof data === 'object'
      ? (data as { nodes?: unknown }).nodes
      : null;
  if (!Array.isArray(nodes)) return [];
  const keys = new Set<string>();
  for (const node of nodes) {
    const url = imageUrlOf(node);
    if (typeof url !== 'string' || !url.startsWith(folder)) continue;
    const file = url.slice(folder.length);
    if (file.length > 0 && !file.includes('/')) keys.add(url);
  }
  return [...keys];
}

export interface MindmapRepositoryInterface {
  create(
    input: Omit<MindmapsInitializer, 'id' | 'created_at' | 'updated_at'>
  ): Promise<Mindmaps>;
  findById(id: MindmapsId, userId: UsersId): Promise<Mindmaps | null>;
  findByUserId(userId: UsersId): Promise<Mindmaps[]>;
  update(
    id: MindmapsId,
    userId: UsersId,
    patch: Partial<Pick<Mindmaps, 'title' | 'data'>>
  ): Promise<Mindmaps | null>;
  delete(id: MindmapsId, userId: UsersId): Promise<MindmapsId | null>;
  countByUserId(userId: UsersId): Promise<number>;
}

export class MindmapRepository implements MindmapRepositoryInterface {
  constructor(private readonly database: Knex) {}

  async create(
    input: Omit<MindmapsInitializer, 'id' | 'created_at' | 'updated_at'>
  ): Promise<Mindmaps> {
    const [row] = await this.database(TABLE)
      .insert({
        user_id: input.user_id,
        title: input.title ?? 'Untitled',
        data: input.data ?? { nodes: [], edges: [] },
      })
      .returning<Mindmaps[]>('*');
    return row;
  }

  async findById(id: MindmapsId, userId: UsersId): Promise<Mindmaps | null> {
    const row = await this.database<Mindmaps>(TABLE)
      .select('*')
      .where({ id, user_id: userId })
      .first();
    return row ?? null;
  }

  findByUserId(userId: UsersId): Promise<Mindmaps[]> {
    return this.database<Mindmaps>(TABLE)
      .select('*')
      .where({ user_id: userId })
      .orderBy('updated_at', 'desc');
  }

  async update(
    id: MindmapsId,
    userId: UsersId,
    patch: Partial<Pick<Mindmaps, 'title' | 'data'>>
  ): Promise<Mindmaps | null> {
    if (patch.data == null) {
      return this.updateRow(this.database, id, userId, patch);
    }
    return this.database.transaction(async (trx) => {
      const previous = await trx<Mindmaps>(TABLE)
        .select('data')
        .where({ id, user_id: userId })
        .forUpdate()
        .first();
      if (previous == null) return null;
      const row = await this.updateRow(trx, id, userId, patch);
      if (row == null) return null;
      const folder = imageFolder(userId, row.id);
      const stillShown = new Set(storedImageKeys(row.data, folder));
      const removed = storedImageKeys(previous.data, folder).filter(
        (key) => !stillShown.has(key)
      );
      await this.queueRemovedImages(trx, row.id, userId, removed);
      return row;
    });
  }

  private async queueRemovedImages(
    trx: Knex.Transaction,
    mapId: MindmapsId,
    userId: UsersId,
    removed: string[]
  ) {
    if (removed.length === 0) return;
    const queued = new Set<string>(
      await trx(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .where({ mindmap_id: mapId })
        .whereNotNull('object_key')
        .pluck('object_key')
    );
    const room = Math.max(MAX_QUEUED_IMAGES_PER_MAP - queued.size, 0);
    const toQueue = [
      ...removed.filter((key) => queued.has(key)),
      ...removed.filter((key) => !queued.has(key)).slice(0, room),
    ];
    if (toQueue.length === 0) return;
    const removedAt = new Date();
    await trx(MINDMAP_STORAGE_CLEANUPS_TABLE)
      .insert(
        toQueue.map((objectKey) => ({
          mindmap_id: mapId,
          user_id: userId,
          object_key: objectKey,
          created_at: removedAt,
        }))
      )
      .onConflict('object_key')
      .merge(['created_at']);
  }

  private async updateRow(
    executor: Knex | Knex.Transaction,
    id: MindmapsId,
    userId: UsersId,
    patch: Partial<Pick<Mindmaps, 'title' | 'data'>>
  ): Promise<Mindmaps | null> {
    const [row] = await executor<Mindmaps>(TABLE)
      .where({ id, user_id: userId })
      .update({ ...patch, updated_at: new Date() })
      .returning<Mindmaps[]>('*');
    return row ?? null;
  }

  async delete(id: MindmapsId, userId: UsersId): Promise<MindmapsId | null> {
    return this.database.transaction(async (trx) => {
      const removed = await trx(TABLE)
        .where({ id, user_id: userId })
        .del()
        .returning<Pick<Mindmaps, 'id'>[]>('id');
      const storedId = removed[0]?.id;
      if (storedId == null) return null;
      await trx(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .insert({ mindmap_id: storedId, user_id: userId })
        .onConflict()
        .ignore();
      return storedId;
    });
  }

  async countByUserId(userId: UsersId): Promise<number> {
    const [result] = await this.database(TABLE)
      .where({ user_id: userId })
      .count('id as count');
    return Number((result as { count: string | number }).count);
  }
}
