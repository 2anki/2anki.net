import type { Knex } from 'knex';

import StorageHandler from '../../lib/storage/StorageHandler';
import {
  MindmapStorageCleanupRepository,
  MindmapStorageCleanupRepositoryInterface,
  PendingMindmapStorageCleanup,
  QueuedMindmapStorageCleanup,
} from '../../data_layer/MindmapStorageCleanupRepository';

export type MindmapImageStorage = Pick<
  StorageHandler,
  'listByPrefix' | 'deleteObjects'
>;

export interface MindmapStorageRetryResult {
  completed: number;
  failed: number;
}

export const MAX_CLEANUP_ATTEMPTS = 10;
export const REMOVED_IMAGE_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
export const IMAGE_CLEANUPS_PER_ACCOUNT_PER_SWEEP = 50;

const DELETE_BATCH_SIZE = 1000;
const RETRY_BATCH_SIZE = 500;

export function mindmapImagePrefix(
  entry: PendingMindmapStorageCleanup
): string {
  return `mindmaps/${entry.userId}/${entry.mindmapId}/`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDirectChildOf(prefix: string, key: string): boolean {
  if (!key.startsWith(prefix)) return false;
  const file = key.slice(prefix.length);
  return file.length > 0 && !file.includes('/');
}

export class CleanUpMindmapStorageUseCase {
  constructor(
    private readonly queue: MindmapStorageCleanupRepositoryInterface,
    private readonly storage: MindmapImageStorage,
    private readonly now: () => Date = () => new Date()
  ) {}

  async execute(entry: PendingMindmapStorageCleanup): Promise<boolean> {
    try {
      await this.removeImages(entry);
    } catch (error) {
      console.warn('[mindmaps] image cleanup left for retry', {
        mindmapId: entry.mindmapId,
        error: describeError(error),
      });
      this.reportGiveUp(
        entry,
        await this.queue.recordFailedAttempt(entry.mindmapId, this.now())
      );
      return false;
    }
    await this.queue.complete(entry.mindmapId);
    return true;
  }

  async retryPending(): Promise<MindmapStorageRetryResult> {
    const now = this.now();
    const pending = await this.queue.listPending({
      limit: RETRY_BATCH_SIZE,
      maxAttempts: MAX_CLEANUP_ATTEMPTS,
      removedBefore: new Date(now.getTime() - REMOVED_IMAGE_WAIT_MS),
      imagesPerAccount: IMAGE_CLEANUPS_PER_ACCOUNT_PER_SWEEP,
    });
    const result: MindmapStorageRetryResult = { completed: 0, failed: 0 };
    for (const entry of pending) {
      if (await this.retryEntry(entry)) {
        result.completed += 1;
      } else {
        result.failed += 1;
      }
    }
    if (pending.length > 0) {
      console.info('[cleanup] mindmap image cleanups retried', result);
    }
    return result;
  }

  private async retryEntry(
    entry: QueuedMindmapStorageCleanup
  ): Promise<boolean> {
    try {
      if (entry.objectKey == null) {
        return await this.execute(entry);
      }
      return await this.removeImage(entry, entry.objectKey);
    } catch (error) {
      console.warn('[mindmaps] image cleanup retry failed', {
        mindmapId: entry.mindmapId,
        error: describeError(error),
      });
      return false;
    }
  }

  private async removeImage(
    entry: PendingMindmapStorageCleanup,
    objectKey: string
  ): Promise<boolean> {
    if (!isDirectChildOf(mindmapImagePrefix(entry), objectKey)) {
      console.warn('[mindmaps] queued image is outside its map folder', {
        mindmapId: entry.mindmapId,
      });
      await this.queue.completeObject(objectKey);
      return true;
    }
    if (await this.queue.isObjectReferenced(objectKey)) {
      await this.queue.completeObject(objectKey);
      return true;
    }
    try {
      await this.storage.deleteObjects([objectKey]);
      const remaining = await this.storage.listByPrefix(objectKey);
      if (remaining.includes(objectKey)) {
        throw new Error('image still in storage');
      }
    } catch (error) {
      console.warn('[mindmaps] image cleanup left for retry', {
        mindmapId: entry.mindmapId,
        error: describeError(error),
      });
      this.reportGiveUp(
        entry,
        await this.queue.recordFailedObjectAttempt(objectKey, this.now())
      );
      return false;
    }
    await this.queue.completeObject(objectKey);
    return true;
  }

  private reportGiveUp(entry: PendingMindmapStorageCleanup, attempts: number) {
    if (attempts === MAX_CLEANUP_ATTEMPTS) {
      console.warn('[mindmaps] image cleanup gave up', {
        mindmapId: entry.mindmapId,
        attempts,
      });
    }
  }

  private async removeImages(entry: PendingMindmapStorageCleanup) {
    const prefix = mindmapImagePrefix(entry);
    const keys = await this.listOwnKeys(prefix);
    for (let start = 0; start < keys.length; start += DELETE_BATCH_SIZE) {
      await this.storage.deleteObjects(
        keys.slice(start, start + DELETE_BATCH_SIZE)
      );
    }
    if (keys.length === 0) return;
    const remaining = await this.listOwnKeys(prefix);
    if (remaining.length > 0) {
      throw new Error(`${remaining.length} image(s) still in storage`);
    }
  }

  private async listOwnKeys(prefix: string): Promise<string[]> {
    const keys = await this.storage.listByPrefix(prefix);
    return keys.filter((key) => key.startsWith(prefix));
  }
}

export function createMindmapStorageCleanup(
  database: Knex,
  storage: MindmapImageStorage,
  now?: () => Date
): CleanUpMindmapStorageUseCase {
  return new CleanUpMindmapStorageUseCase(
    new MindmapStorageCleanupRepository(database),
    storage,
    now
  );
}
