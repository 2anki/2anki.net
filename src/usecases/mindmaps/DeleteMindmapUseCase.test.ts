import { vi, type MockInstance } from 'vitest';

import { DeleteMindmapUseCase } from './DeleteMindmapUseCase';
import {
  CleanUpMindmapStorageUseCase,
  MindmapImageStorage,
} from './CleanUpMindmapStorageUseCase';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import {
  MindmapStorageCleanupRepositoryInterface,
  PendingCleanupQuery,
  PendingMindmapStorageCleanup,
} from '../../data_layer/MindmapStorageCleanupRepository';
import Mindmaps, { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

const USER = 99 as UsersId;
const OTHER_USER = 7 as UsersId;
const MAP = '00000000-0000-4000-8000-00000000000a' as MindmapsId;
const SIBLING_MAP = '00000000-0000-4000-8000-00000000000b' as MindmapsId;

function key(userId: UsersId, mapId: MindmapsId, file: string): string {
  return `mindmaps/${userId}/${mapId}/${file}`;
}

function imageNode(url: string) {
  return { id: url, label: 'node', image: { url, width: 10, height: 10 } };
}

function mapRow(id: MindmapsId, userId: UsersId, urls: string[]): Mindmaps {
  return {
    id,
    user_id: userId,
    title: 'Synthetic map',
    data: { nodes: urls.map(imageNode), edges: [] },
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
  };
}

class FakeMindmapDatabase
  implements
    MindmapRepositoryInterface,
    MindmapStorageCleanupRepositoryInterface
{
  readonly maps = new Map<MindmapsId, Mindmaps>();
  readonly cleanups = new Map<
    MindmapsId,
    PendingMindmapStorageCleanup & { attempts: number }
  >();
  rejectDelete = false;

  seed(row: Mindmaps) {
    this.maps.set(row.id, row);
  }

  async create(): Promise<Mindmaps> {
    throw new Error('not used');
  }

  async findById(id: MindmapsId, userId: UsersId) {
    const row = this.maps.get(id);
    return row?.user_id === userId ? row : null;
  }

  async findByUserId(userId: UsersId) {
    return [...this.maps.values()].filter((row) => row.user_id === userId);
  }

  async update(): Promise<Mindmaps | null> {
    throw new Error('not used');
  }

  async countByUserId(userId: UsersId) {
    return (await this.findByUserId(userId)).length;
  }

  async delete(id: MindmapsId, userId: UsersId): Promise<MindmapsId | null> {
    if (this.rejectDelete) {
      throw new Error('database unavailable');
    }
    const storedId = id.toLowerCase() as MindmapsId;
    const row = await this.findById(storedId, userId);
    if (row == null) return null;
    this.maps.delete(storedId);
    if (!this.cleanups.has(storedId)) {
      this.cleanups.set(storedId, { mindmapId: storedId, userId, attempts: 0 });
    }
    return storedId;
  }

  async listPending(query: PendingCleanupQuery) {
    return [...this.cleanups.values()]
      .filter(({ attempts }) => attempts < query.maxAttempts)
      .slice(0, query.limit)
      .map(({ mindmapId, userId }) => ({ mindmapId, userId, objectKey: null }));
  }

  async complete(mindmapId: MindmapsId) {
    this.cleanups.delete(mindmapId);
  }

  async recordFailedAttempt(mindmapId: MindmapsId) {
    const entry = this.cleanups.get(mindmapId);
    if (entry == null) return 0;
    entry.attempts += 1;
    return entry.attempts;
  }

  async completeObject() {}

  async recordFailedObjectAttempt() {
    return 0;
  }

  async isObjectReferenced() {
    return false;
  }
}

class FakeObjectStorage implements MindmapImageStorage {
  readonly objects = new Set<string>();
  readonly listCalls: string[] = [];
  readonly deleteCalls: string[][] = [];
  failListTimes = 0;
  failDeleteTimesAfterFirstKey = 0;
  silentlyKeepTimes = 0;

  constructor(keys: string[]) {
    keys.forEach((k) => this.objects.add(k));
  }

  async listByPrefix(prefix: string): Promise<string[]> {
    this.listCalls.push(prefix);
    if (this.failListTimes > 0) {
      this.failListTimes -= 1;
      throw new Error('listing failed');
    }
    return [...this.objects].filter((k) => k.startsWith(prefix)).sort();
  }

  async deleteObjects(keys: string[]): Promise<void> {
    this.deleteCalls.push(keys);
    if (this.failDeleteTimesAfterFirstKey > 0) {
      this.failDeleteTimesAfterFirstKey -= 1;
      this.objects.delete(keys[0]);
      throw new Error('delete failed part way');
    }
    if (this.silentlyKeepTimes > 0) {
      this.silentlyKeepTimes -= 1;
      keys.slice(1).forEach((k) => this.objects.delete(k));
      return;
    }
    keys.forEach((k) => this.objects.delete(k));
  }
}

const mapImages = [
  key(USER, MAP, 'a.png'),
  key(USER, MAP, 'b.jpg'),
  key(USER, MAP, 'c.webp'),
];
const siblingImages = [key(USER, SIBLING_MAP, 'a.png')];
const otherUserImages = [key(OTHER_USER, MAP, 'a.png')];

function setUp() {
  const db = new FakeMindmapDatabase();
  db.seed(mapRow(MAP, USER, mapImages));
  db.seed(mapRow(SIBLING_MAP, USER, siblingImages));
  const storage = new FakeObjectStorage([
    ...mapImages,
    ...siblingImages,
    ...otherUserImages,
  ]);
  const cleanup = new CleanUpMindmapStorageUseCase(db, storage);
  const useCase = new DeleteMindmapUseCase(db, cleanup);
  return { db, storage, cleanup, useCase };
}

describe('DeleteMindmapUseCase', () => {
  let warnSpy: MockInstance;
  let errorSpy: MockInstance;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('removes the map and every image under its prefix, leaving no pending work', async () => {
    const { db, storage, useCase } = setUp();

    await useCase.execute(MAP, USER);

    expect(db.maps.has(MAP)).toBe(false);
    expect(mapImages.filter((k) => storage.objects.has(k))).toEqual([]);
    expect(db.cleanups.size).toBe(0);
    expect(storage.listCalls[0]).toBe(`mindmaps/${USER}/${MAP}/`);
  });

  it('cleans up the stored id prefix when the map is deleted by an uppercase id', async () => {
    const { db, storage, useCase } = setUp();

    await useCase.execute(MAP.toUpperCase() as MindmapsId, USER);

    expect(db.maps.has(MAP)).toBe(false);
    expect(mapImages.filter((k) => storage.objects.has(k))).toEqual([]);
    expect(storage.listCalls[0]).toBe(`mindmaps/${USER}/${MAP}/`);
    expect(db.cleanups.size).toBe(0);
  });

  it('keeps the map, its image references and its objects when the database delete rejects', async () => {
    const { db, storage, useCase } = setUp();
    db.rejectDelete = true;

    await expect(useCase.execute(MAP, USER)).rejects.toThrow(
      'database unavailable'
    );

    expect(db.maps.get(MAP)?.data).toEqual(mapRow(MAP, USER, mapImages).data);
    expect(mapImages.every((k) => storage.objects.has(k))).toBe(true);
    expect(storage.listCalls).toEqual([]);
    expect(storage.deleteCalls).toEqual([]);
    expect(db.cleanups.size).toBe(0);
  });

  it('touches no storage when the map does not belong to the caller', async () => {
    const { db, storage, useCase } = setUp();

    await useCase.execute(MAP, OTHER_USER);

    expect(db.maps.has(MAP)).toBe(true);
    expect(storage.listCalls).toEqual([]);
    expect(storage.objects.size).toBe(5);
    expect(db.cleanups.size).toBe(0);
  });

  it('deletes the map and keeps the cleanup queued when listing fails', async () => {
    const { db, storage, useCase } = setUp();
    storage.failListTimes = 1;

    await useCase.execute(MAP, USER);

    expect(db.maps.has(MAP)).toBe(false);
    expect(mapImages.every((k) => storage.objects.has(k))).toBe(true);
    expect(db.cleanups.get(MAP)).toMatchObject({ userId: USER, attempts: 1 });
  });

  it('finishes a partial removal on the next retry', async () => {
    const { db, storage, cleanup, useCase } = setUp();
    storage.failDeleteTimesAfterFirstKey = 1;

    await useCase.execute(MAP, USER);

    expect(storage.objects.has(mapImages[0])).toBe(false);
    expect(storage.objects.has(mapImages[1])).toBe(true);
    expect(db.cleanups.get(MAP)).toMatchObject({ attempts: 1 });

    const result = await cleanup.retryPending();

    expect(result).toEqual({ completed: 1, failed: 0 });
    expect(mapImages.filter((k) => storage.objects.has(k))).toEqual([]);
    expect(db.cleanups.size).toBe(0);
  });

  it('keeps the cleanup queued when storage reports success but an object is still there', async () => {
    const { db, storage, cleanup, useCase } = setUp();
    storage.silentlyKeepTimes = 1;

    await useCase.execute(MAP, USER);

    expect(storage.objects.has(mapImages[0])).toBe(true);
    expect(db.cleanups.get(MAP)).toMatchObject({ attempts: 1 });

    expect(await cleanup.retryPending()).toEqual({ completed: 1, failed: 0 });
    expect(storage.objects.has(mapImages[0])).toBe(false);
    expect(db.cleanups.size).toBe(0);
  });

  it('counts a retry that fails again and leaves it for the next pass', async () => {
    const { db, storage, cleanup, useCase } = setUp();
    storage.failListTimes = 2;

    await useCase.execute(MAP, USER);
    const result = await cleanup.retryPending();

    expect(result).toEqual({ completed: 0, failed: 1 });
    expect(db.cleanups.get(MAP)).toMatchObject({ attempts: 2 });
  });

  it('is idempotent when retried after the cleanup already finished', async () => {
    const { db, storage, cleanup, useCase } = setUp();

    await useCase.execute(MAP, USER);
    const deletesAfterFirstRun = storage.deleteCalls.length;
    const first = await cleanup.retryPending();
    const second = await cleanup.retryPending();
    const direct = await cleanup.execute({ mindmapId: MAP, userId: USER });

    expect(first).toEqual({ completed: 0, failed: 0 });
    expect(second).toEqual({ completed: 0, failed: 0 });
    expect(direct).toBe(true);
    expect(storage.deleteCalls.length).toBe(deletesAfterFirstRun);
    expect(db.cleanups.size).toBe(0);
    expect(storage.objects.size).toBe(2);
  });

  it('is idempotent when the same map is deleted twice', async () => {
    const { db, storage, useCase } = setUp();

    await useCase.execute(MAP, USER);
    await useCase.execute(MAP, USER);

    expect(db.cleanups.size).toBe(0);
    expect(storage.objects.size).toBe(2);
  });

  it('never touches another map of the same user or the same map id under another user', async () => {
    const { db, storage, cleanup, useCase } = setUp();
    storage.failDeleteTimesAfterFirstKey = 1;

    await useCase.execute(MAP, USER);
    await cleanup.retryPending();

    expect(db.maps.get(SIBLING_MAP)?.data).toEqual(
      mapRow(SIBLING_MAP, USER, siblingImages).data
    );
    expect([...storage.objects].sort()).toEqual(
      [...siblingImages, ...otherUserImages].sort()
    );
    expect(storage.deleteCalls.flat().every((k) => mapImages.includes(k))).toBe(
      true
    );
  });

  it('deletes large maps in batches the storage API accepts', async () => {
    const db = new FakeMindmapDatabase();
    const keys = Array.from({ length: 1001 }, (_, i) =>
      key(USER, MAP, `${i}.png`)
    );
    db.seed(mapRow(MAP, USER, []));
    const storage = new FakeObjectStorage(keys);
    const useCase = new DeleteMindmapUseCase(
      db,
      new CleanUpMindmapStorageUseCase(db, storage)
    );

    await useCase.execute(MAP, USER);

    expect(storage.deleteCalls.map((batch) => batch.length)).toEqual([1000, 1]);
    expect(storage.objects.size).toBe(0);
    expect(db.cleanups.size).toBe(0);
  });

  it('still answers once the map is gone when recording the failed attempt also fails', async () => {
    const { db, storage, useCase } = setUp();
    storage.failListTimes = 1;
    db.recordFailedAttempt = vi.fn().mockRejectedValue(new Error('db blip'));

    await expect(useCase.execute(MAP, USER)).resolves.toBeUndefined();

    expect(db.maps.has(MAP)).toBe(false);
    expect(db.cleanups.has(MAP)).toBe(true);
  });
});
