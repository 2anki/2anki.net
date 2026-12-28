import { vi } from 'vitest';
import Knex, { Knex as KnexType } from 'knex';
import { randomUUID } from 'node:crypto';

import KnexConfig from '../../KnexConfig';
import { MindmapRepository } from '../../data_layer/MindmapRepository';
import { MINDMAP_STORAGE_CLEANUPS_TABLE } from '../../data_layer/MindmapStorageCleanupRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import {
  IMAGE_CLEANUPS_PER_ACCOUNT_PER_SWEEP,
  MAX_CLEANUP_ATTEMPTS,
  MindmapImageStorage,
  REMOVED_IMAGE_WAIT_MS,
  createMindmapStorageCleanup,
} from './CleanUpMindmapStorageUseCase';

const SAMPLE_HASH = 'bcrypt-test-fixture';
const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const REMOVED_AT = new Date('2026-12-28T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

class FakeObjectStorage implements MindmapImageStorage {
  readonly objects: Set<string>;
  readonly ownKeys: Set<string>;
  deleteCalls = 0;
  failDeletes = false;

  constructor(keys: string[]) {
    this.objects = new Set(keys);
    this.ownKeys = new Set(keys);
  }

  async listByPrefix(prefix: string): Promise<string[]> {
    return [...this.objects].filter((key) => key.startsWith(prefix));
  }

  async deleteObjects(keys: string[]): Promise<void> {
    if (keys.some((key) => this.ownKeys.has(key))) {
      this.deleteCalls += 1;
    }
    if (this.failDeletes) {
      throw new Error('storage unavailable');
    }
    keys.forEach((key) => this.objects.delete(key));
  }
}

function imageNode(id: string, url: string) {
  return { id, label: id, image: { url, width: 10, height: 10 } };
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'CleanUpMindmapStorageUseCase — integration',
  () => {
    const db = Knex(KnexConfig);
    let trx: KnexType.Transaction;
    let userId: UsersId;
    let otherUserId: UsersId;

    async function newUser(label: string): Promise<UsersId> {
      const rows = await trx('users')
        .insert({
          name: label,
          email: `${label}-${randomUUID()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      return rows[0].id as UsersId;
    }

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(REMOVED_AT);
      trx = await db.transaction();
      userId = await newUser('mindmap-sweep-owner');
      otherUserId = await newUser('mindmap-sweep-other');
      vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    afterEach(async () => {
      await trx.rollback();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    afterAll(() => db.destroy());

    function key(owner: UsersId, mapId: MindmapsId, file: string) {
      return `mindmaps/${owner}/${mapId}/${file}`;
    }

    function sweepAt(storage: FakeObjectStorage, at: Date) {
      const cleanup = createMindmapStorageCleanup(trx, storage, () => at);
      return cleanup.retryPending();
    }

    const afterTheWait = new Date(
      REMOVED_AT.getTime() + REMOVED_IMAGE_WAIT_MS + DAY_MS
    );

    async function mapWithImages(owner: UsersId, files: string[]) {
      const repo = new MindmapRepository(trx);
      const created = await repo.create({ user_id: owner, title: 'Map' });
      const keys = files.map((file) => key(owner, created.id, file));
      await repo.update(created.id, owner, {
        data: {
          nodes: keys.map((k, index) => imageNode(`n${index}`, k)),
          edges: [],
        },
      });
      return { repo, map: created, keys };
    }

    function queueRows() {
      return trx(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .whereIn('user_id', [userId, otherUserId])
        .select('object_key');
    }

    it('erases an image an edit removed once the wait has passed, and keeps the rest', async () => {
      const { repo, map, keys } = await mapWithImages(userId, [
        'gone.png',
        'kept.png',
      ]);
      const kept = keys[1];
      const storage = new FakeObjectStorage(keys);
      await repo.update(map.id, userId, {
        data: { nodes: [imageNode('n1', kept)], edges: [] },
      });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual([kept]);
      expect(await queueRows()).toEqual([]);
    });

    it('erases the old image when a node gets a new one', async () => {
      const { repo, map, keys } = await mapWithImages(userId, ['old.png']);
      const replacement = key(userId, map.id, 'new.png');
      const storage = new FakeObjectStorage([...keys, replacement]);
      await repo.update(map.id, userId, {
        data: { nodes: [imageNode('n0', replacement)], edges: [] },
      });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual([replacement]);
    });

    it('leaves a removed image in storage and queued during the wait', async () => {
      const { repo, map, keys } = await mapWithImages(userId, ['soon.png']);
      const storage = new FakeObjectStorage(keys);
      await repo.update(map.id, userId, { data: { nodes: [], edges: [] } });

      await sweepAt(storage, new Date(REMOVED_AT.getTime() + DAY_MS));

      expect([...storage.objects]).toEqual(keys);
      expect(await queueRows()).toEqual([{ object_key: keys[0] }]);
    });

    it('keeps an image the map shows again, and clears its row', async () => {
      const { repo, map, keys } = await mapWithImages(userId, ['back.png']);
      const storage = new FakeObjectStorage(keys);
      await repo.update(map.id, userId, { data: { nodes: [], edges: [] } });
      await trx('mindmaps')
        .where({ id: map.id })
        .update({ data: { nodes: [imageNode('n0', keys[0])], edges: [] } });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual(keys);
      expect(storage.deleteCalls).toBe(0);
      expect(await queueRows()).toEqual([]);
    });

    it.each([
      ['another map of the same user', 'same'],
      ['a map of another user', 'other'],
    ])('keeps a removed image that %s still shows', async (_label, holder) => {
      const { repo, map, keys } = await mapWithImages(userId, ['held.png']);
      const storage = new FakeObjectStorage(keys);
      await trx('mindmaps').insert({
        user_id: holder === 'same' ? userId : otherUserId,
        title: 'Holder',
        data: { nodes: [imageNode('h', keys[0])], edges: [] },
      });
      await repo.update(map.id, userId, { data: { nodes: [], edges: [] } });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual(keys);
      expect(storage.deleteCalls).toBe(0);
      expect(await queueRows()).toEqual([]);
    });

    it('never erases a queued object outside the map own image folder', async () => {
      const repo = new MindmapRepository(trx);
      const map = await repo.create({ user_id: userId, title: 'Map' });
      const stray = 'uploads/deck.apkg';
      const storage = new FakeObjectStorage([stray]);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await trx(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: map.id,
        user_id: userId,
        object_key: stray,
        created_at: REMOVED_AT,
      });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual([stray]);
      expect(storage.deleteCalls).toBe(0);
      expect(await queueRows()).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        '[mindmaps] queued image is outside its map folder',
        { mindmapId: map.id }
      );
    });

    it.each(['removed image', 'deleted map'])(
      'stops retrying a %s cleanup that keeps failing, and says so once',
      async (kind) => {
        const { repo, map, keys } = await mapWithImages(userId, ['stuck.png']);
        const storage = new FakeObjectStorage(keys);
        storage.failDeletes = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        if (kind === 'deleted map') {
          await repo.delete(map.id, userId);
        } else {
          await repo.update(map.id, userId, { data: { nodes: [], edges: [] } });
        }

        for (let run = 0; run < MAX_CLEANUP_ATTEMPTS + 2; run += 1) {
          await sweepAt(
            storage,
            new Date(afterTheWait.getTime() + run * DAY_MS)
          );
        }

        expect(storage.deleteCalls).toBe(MAX_CLEANUP_ATTEMPTS);
        expect(
          warn.mock.calls.filter(
            ([message, detail]) =>
              message === '[mindmaps] image cleanup gave up' &&
              (detail as { mindmapId?: string }).mindmapId === map.id
          )
        ).toEqual([
          [
            '[mindmaps] image cleanup gave up',
            { mindmapId: map.id, attempts: MAX_CLEANUP_ATTEMPTS },
          ],
        ]);
        expect(await queueRows()).toHaveLength(1);
        expect([...storage.objects]).toEqual(keys);
      }
    );

    it("still erases another account's deleted map and removed image while one account floods the queue", async () => {
      const flooder = await mapWithImages(userId, []);
      const floodSize = 600;
      await trx(MINDMAP_STORAGE_CLEANUPS_TABLE).insert(
        Array.from({ length: floodSize }, (_, index) => ({
          mindmap_id: flooder.map.id,
          user_id: userId,
          object_key: key(userId, flooder.map.id, `made-up-${index}.png`),
          created_at: REMOVED_AT,
        }))
      );
      const deleted = await mapWithImages(otherUserId, ['d.png']);
      const edited = await mapWithImages(otherUserId, ['gone.png']);
      const storage = new FakeObjectStorage([...deleted.keys, ...edited.keys]);
      await deleted.repo.delete(deleted.map.id, otherUserId);
      await edited.repo.update(edited.map.id, otherUserId, {
        data: { nodes: [], edges: [] },
      });

      await sweepAt(storage, afterTheWait);

      expect([...storage.objects]).toEqual([]);
      expect(
        await trx(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
          user_id: otherUserId,
        })
      ).toEqual([]);
      expect(
        await trx(MINDMAP_STORAGE_CLEANUPS_TABLE).where({ user_id: userId })
      ).toHaveLength(floodSize - IMAGE_CLEANUPS_PER_ACCOUNT_PER_SWEEP);
    });

    it("erases every image of the maps a deleted account still owned, and no one else's", async () => {
      const first = await mapWithImages(userId, ['a.png', 'b.png']);
      const second = await mapWithImages(userId, ['c.png']);
      const bystander = await mapWithImages(otherUserId, ['d.png']);
      const storage = new FakeObjectStorage([
        ...first.keys,
        ...second.keys,
        ...bystander.keys,
      ]);

      await new UsersRepository(trx).deleteUser(String(userId));
      await sweepAt(storage, REMOVED_AT);

      expect([...storage.objects]).toEqual(bystander.keys);
      expect(await queueRows()).toEqual([]);
    });
  }
);
