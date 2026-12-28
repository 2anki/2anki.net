import type { Knex } from 'knex';

import StorageHandler from '../../lib/storage/StorageHandler';
import {
  MindmapStorageCleanupRepository,
  MindmapStorageCleanupRepositoryInterface,
  PendingMindmapStorageCleanup,
} from '../../data_layer/MindmapStorageCleanupRepository';

export type MindmapImageStorage = Pick<
  StorageHandler,
  'listByPrefix' | 'deleteObjects'
>;

export interface MindmapStorageRetryResult {
  completed: number;
  failed: number;
}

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
      await this.queue.recordFailedAttempt(entry.mindmapId, this.now());
      return false;
    }
    await this.queue.complete(entry.mindmapId);
    return true;
  }

  async retryPending(): Promise<MindmapStorageRetryResult> {
    const pending = await this.queue.listPending(RETRY_BATCH_SIZE);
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
    entry: PendingMindmapStorageCleanup
  ): Promise<boolean> {
    try {
      return await this.execute(entry);
    } catch (error) {
      console.warn('[mindmaps] image cleanup retry failed', {
        mindmapId: entry.mindmapId,
        error: describeError(error),
      });
      return false;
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
  storage: MindmapImageStorage
): CleanUpMindmapStorageUseCase {
  return new CleanUpMindmapStorageUseCase(
    new MindmapStorageCleanupRepository(database),
    storage
  );
}
