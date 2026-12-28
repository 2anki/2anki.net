import { vi } from 'vitest';

import {
  MindmapStorageCleanupRepositoryInterface,
  PendingCleanupQuery,
  PendingMindmapStorageCleanup,
} from '../../data_layer/MindmapStorageCleanupRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import {
  CleanUpMindmapStorageUseCase,
  MindmapImageStorage,
} from './CleanUpMindmapStorageUseCase';

const FAILING_MAP = '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b' as MindmapsId;
const HEALTHY_MAP = '9e8d7c6b-5a49-4382-9716-0f1e2d3c4b5a' as MindmapsId;
const USER = 42 as UsersId;

class InMemoryCleanupQueue implements MindmapStorageCleanupRepositoryInterface {
  completed: MindmapsId[] = [];
  failedAttempts: MindmapsId[] = [];
  rejectRecordFor = new Set<MindmapsId>();

  constructor(private readonly pending: PendingMindmapStorageCleanup[]) {}

  async listPending(query: PendingCleanupQuery) {
    return this.pending
      .slice(0, query.limit)
      .map((entry) => ({ ...entry, objectKey: null }));
  }

  async complete(mindmapId: MindmapsId) {
    this.completed.push(mindmapId);
  }

  async recordFailedAttempt(mindmapId: MindmapsId) {
    if (this.rejectRecordFor.has(mindmapId)) {
      throw new Error('connection reset by db host');
    }
    this.failedAttempts.push(mindmapId);
    return this.failedAttempts.length;
  }

  async completeObject() {}

  async recordFailedObjectAttempt() {
    return 0;
  }

  async isObjectReferenced() {
    return false;
  }
}

function storageFailingFor(mapId: MindmapsId): MindmapImageStorage {
  const stored = new Map<string, string[]>([
    [
      `mindmaps/${USER}/${FAILING_MAP}/`,
      [`mindmaps/${USER}/${FAILING_MAP}/a.png`],
    ],
    [
      `mindmaps/${USER}/${HEALTHY_MAP}/`,
      [`mindmaps/${USER}/${HEALTHY_MAP}/b.png`],
    ],
  ]);
  return {
    listByPrefix: vi.fn(async (prefix: string) => stored.get(prefix) ?? []),
    deleteObjects: vi.fn(async (keys: string[]) => {
      if (keys.some((key) => key.includes(mapId))) {
        throw new Error('storage unavailable');
      }
      for (const [prefix, prefixKeys] of stored) {
        stored.set(
          prefix,
          prefixKeys.filter((key) => !keys.includes(key))
        );
      }
    }),
  };
}

describe('CleanUpMindmapStorageUseCase.retryPending', () => {
  it('keeps retrying later entries when recording one failure rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const queue = new InMemoryCleanupQueue([
      { mindmapId: FAILING_MAP, userId: USER },
      { mindmapId: HEALTHY_MAP, userId: USER },
    ]);
    queue.rejectRecordFor.add(FAILING_MAP);
    const useCase = new CleanUpMindmapStorageUseCase(
      queue,
      storageFailingFor(FAILING_MAP)
    );

    const result = await useCase.retryPending();

    expect(result).toEqual({ completed: 1, failed: 1 });
    expect(queue.completed).toEqual([HEALTHY_MAP]);
    expect(warn).toHaveBeenCalledWith('[mindmaps] image cleanup retry failed', {
      mindmapId: FAILING_MAP,
      error: 'connection reset by db host',
    });
    vi.restoreAllMocks();
  });
});
