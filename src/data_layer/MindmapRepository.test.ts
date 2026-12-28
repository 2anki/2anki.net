import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import {
  MAX_QUEUED_IMAGES_PER_MAP,
  MindmapRepository,
} from './MindmapRepository';
import {
  MINDMAP_STORAGE_CLEANUPS_TABLE,
  MindmapStorageCleanupRepository,
} from './MindmapStorageCleanupRepository';
import { MindmapsId } from './public/Mindmaps';
import { UsersId } from './public/Users';
import { MindmapData } from '../usecases/mindmaps/MindmapData';

const SAMPLE_HASH = 'bcrypt-test-fixture';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'MindmapRepository — integration',
  () => {
    const db = Knex(KnexConfig);
    let userId: UsersId;

    beforeEach(async () => {
      const rows = await db('users')
        .insert({
          name: 'mindmap-test-user',
          email: `mindmap-test-${Date.now()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      userId = rows[0].id as UsersId;
    });

    afterEach(async () => {
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({ user_id: userId }).del();
      await db('mindmaps').where({ user_id: userId }).del();
      await db('users').where({ id: userId }).del();
    });

    afterAll(() => db.destroy());

    it('create returns a row with the supplied title and data', async () => {
      const repo = new MindmapRepository(db);
      const data: MindmapData = {
        nodes: [{ id: '1', label: 'Root' }],
        edges: [],
      };

      const result = await repo.create({
        user_id: userId,
        title: 'Test map',
        data,
      });

      expect(result.title).toBe('Test map');
      expect(result.data).toMatchObject(data);
      expect(typeof result.id).toBe('string');
    });

    it('findById returns the row after create', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({
        user_id: userId,
        title: 'Find me',
        data: { nodes: [], edges: [] },
      });

      const found = await repo.findById(created.id, userId);

      expect(found?.id).toBe(created.id);
      expect(found?.title).toBe('Find me');
    });

    it('findById returns null when the row does not exist', async () => {
      const repo = new MindmapRepository(db);

      const result = await repo.findById(
        '00000000-0000-0000-0000-000000000000' as MindmapsId,
        userId
      );

      expect(result).toBeNull();
    });

    it('findByUserId returns only rows belonging to the given user', async () => {
      const repo = new MindmapRepository(db);
      await repo.create({
        user_id: userId,
        title: 'Map A',
        data: { nodes: [], edges: [] },
      });
      await repo.create({
        user_id: userId,
        title: 'Map B',
        data: { nodes: [], edges: [] },
      });

      const rows = await repo.findByUserId(userId);

      expect(rows.length).toBe(2);
      expect(rows.every((r) => r.user_id === userId)).toBe(true);
    });

    it('update changes title and data, then findById reflects the change', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({
        user_id: userId,
        title: 'Before',
        data: { nodes: [], edges: [] },
      });
      const newData: MindmapData = {
        nodes: [{ id: 'n1', label: 'Updated' }],
        edges: [],
      };

      const updated = await repo.update(created.id, userId, {
        title: 'After',
        data: newData,
      });

      expect(updated?.title).toBe('After');
      expect(updated?.data).toMatchObject(newData);

      const fetched = await repo.findById(created.id, userId);
      expect(fetched?.title).toBe('After');
    });

    it('update with a non-existent id returns null', async () => {
      const repo = new MindmapRepository(db);

      const result = await repo.update(
        '00000000-0000-0000-0000-000000000000' as MindmapsId,
        userId,
        { title: 'Ghost' }
      );

      expect(result).toBeNull();
    });

    it('delete removes the row so findById returns null', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({
        user_id: userId,
        title: 'Delete me',
        data: { nodes: [], edges: [] },
      });

      await repo.delete(created.id, userId);

      expect(await repo.findById(created.id, userId)).toBeNull();
    });

    it('delete with a non-existent id returns null and queues nothing', async () => {
      const repo = new MindmapRepository(db);
      const missing = '00000000-0000-0000-0000-000000000000' as MindmapsId;

      await expect(repo.delete(missing, userId)).resolves.toBeNull();

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({ mindmap_id: missing })
      ).toEqual([]);
    });

    it('delete by an uppercase id returns and queues the stored lowercase id', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({ user_id: userId, title: 'Shouted' });
      const shouted = created.id.toUpperCase() as MindmapsId;

      await expect(repo.delete(shouted, userId)).resolves.toBe(created.id);

      const queued = await new MindmapStorageCleanupRepository(db).listPending({
        limit: 1000,
        maxAttempts: 10,
        removedBefore: new Date(),
        imagesPerAccount: 10_000,
      });
      expect(queued.filter((entry) => entry.userId === userId)).toEqual([
        { mindmapId: created.id, userId, objectKey: null },
      ]);
    });

    it('delete queues the image cleanup for that map only', async () => {
      const repo = new MindmapRepository(db);
      const doomed = await repo.create({ user_id: userId, title: 'Doomed' });
      const kept = await repo.create({ user_id: userId, title: 'Kept' });

      await expect(repo.delete(doomed.id, userId)).resolves.toBe(doomed.id);

      const queued = await new MindmapStorageCleanupRepository(db).listPending({
        limit: 1000,
        maxAttempts: 10,
        removedBefore: new Date(),
        imagesPerAccount: 10_000,
      });
      expect(queued.filter((entry) => entry.userId === userId)).toEqual([
        { mindmapId: doomed.id, userId, objectKey: null },
      ]);
      expect(await repo.findById(kept.id, userId)).toMatchObject({
        id: kept.id,
      });
    });

    it('delete by another user keeps the map and queues nothing', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({ user_id: userId, title: 'Mine' });
      const stranger = (userId + 1_000_000) as UsersId;

      await expect(repo.delete(created.id, stranger)).resolves.toBeNull();

      expect(await repo.findById(created.id, userId)).toMatchObject({
        id: created.id,
      });
      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
          mindmap_id: created.id,
        })
      ).toEqual([]);
    });

    it('delete keeps the map and its data when queueing the cleanup fails', async () => {
      const repo = new MindmapRepository(db);
      const data: MindmapData = {
        nodes: [
          {
            id: '1',
            label: 'Root',
            image: {
              url: `mindmaps/${userId}/x/a.png`,
              width: 1,
              height: 1,
            },
          },
        ],
        edges: [],
      };
      const created = await repo.create({ user_id: userId, title: 'T', data });
      const impatientDb = Knex({
        ...KnexConfig,
        pool: {
          min: 0,
          max: 1,
          afterCreate: (
            connection: { query: (sql: string, done: () => void) => void },
            done: (error: Error | null, connection: unknown) => void
          ) => {
            connection.query("SET lock_timeout = '200ms'", () =>
              done(null, connection)
            );
          },
        },
      });
      const queueHolder = await db.transaction();
      try {
        await queueHolder(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
          mindmap_id: created.id,
          user_id: userId,
        });
        await expect(
          new MindmapRepository(impatientDb).delete(created.id, userId)
        ).rejects.toMatchObject({ code: '55P03' });
      } finally {
        await queueHolder.rollback();
        await impatientDb.destroy();
      }

      const survivor = await repo.findById(created.id, userId);
      expect(survivor?.data).toEqual(data);
    });

    it('the cleanup queue records failed attempts and completes idempotently', async () => {
      const repo = new MindmapRepository(db);
      const queue = new MindmapStorageCleanupRepository(db);
      const created = await repo.create({ user_id: userId, title: 'Q' });
      await repo.delete(created.id, userId);
      const at = new Date('2026-12-28T10:00:00.000Z');

      await queue.recordFailedAttempt(created.id, at);
      await queue.recordFailedAttempt(created.id, at);

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ mindmap_id: created.id })
          .first()
      ).toMatchObject({ attempts: 2, last_attempt_at: at, user_id: userId });

      await queue.complete(created.id);
      await queue.complete(created.id);

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
          mindmap_id: created.id,
        })
      ).toEqual([]);
    });

    function imageNode(id: string, url: string) {
      return { id, label: id, image: { url, width: 10, height: 10 } };
    }

    function imageKey(mapId: MindmapsId, file: string) {
      return `mindmaps/${userId}/${mapId}/${file}`;
    }

    function queuedImages(mapId: MindmapsId): Promise<string[]> {
      return db(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .where({ mindmap_id: mapId })
        .whereNotNull('object_key')
        .orderBy('object_key')
        .pluck('object_key');
    }

    async function newMap() {
      const repo = new MindmapRepository(db);
      const created = await repo.create({ user_id: userId, title: 'Images' });
      return { repo, created };
    }

    it('update queues an image an edit removed from the map', async () => {
      const { repo, created } = await newMap();
      const removed = imageKey(created.id, 'removed.png');
      const kept = imageKey(created.id, 'kept.png');
      await repo.update(created.id, userId, {
        data: {
          nodes: [imageNode('a', removed), imageNode('b', kept)],
          edges: [],
        },
      });

      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('b', kept)], edges: [] },
      });

      expect(await queuedImages(created.id)).toEqual([removed]);
      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ object_key: removed })
          .first()
      ).toMatchObject({ mindmap_id: created.id, user_id: userId, attempts: 0 });
    });

    it('update queues the old image when a node gets a new one', async () => {
      const { repo, created } = await newMap();
      const before = imageKey(created.id, 'before.png');
      const after = imageKey(created.id, 'after.png');
      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('a', before)], edges: [] },
      });

      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('a', after)], edges: [] },
      });

      expect(await queuedImages(created.id)).toEqual([before]);
    });

    it('update queues nothing while another node still shows the image', async () => {
      const { repo, created } = await newMap();
      const shared = imageKey(created.id, 'shared.png');
      await repo.update(created.id, userId, {
        data: {
          nodes: [imageNode('a', shared), imageNode('b', shared)],
          edges: [],
        },
      });

      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('b', shared)], edges: [] },
      });

      expect(await queuedImages(created.id)).toEqual([]);
    });

    it('update of the title alone queues nothing', async () => {
      const { repo, created } = await newMap();
      await repo.update(created.id, userId, {
        data: {
          nodes: [imageNode('a', imageKey(created.id, 'a.png'))],
          edges: [],
        },
      });

      await repo.update(created.id, userId, { title: 'Renamed' });

      expect(await queuedImages(created.id)).toEqual([]);
    });

    it('update by another user changes nothing and queues nothing', async () => {
      const { repo, created } = await newMap();
      const image = imageKey(created.id, 'a.png');
      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('a', image)], edges: [] },
      });
      const stranger = (userId + 1_000_000) as UsersId;

      await expect(
        repo.update(created.id, stranger, { data: { nodes: [], edges: [] } })
      ).resolves.toBeNull();

      expect(await queuedImages(created.id)).toEqual([]);
      expect((await repo.findById(created.id, userId))?.data).toMatchObject({
        nodes: [imageNode('a', image)],
      });
    });

    it('update never queues an object outside the map own image folder', async () => {
      const { repo, created } = await newMap();
      const sibling = await repo.create({ user_id: userId, title: 'Sibling' });
      await db('mindmaps')
        .where({ id: created.id })
        .update({
          data: {
            nodes: [
              imageNode('a', imageKey(sibling.id, 'a.png')),
              imageNode('b', `mindmaps/${userId + 1}/${created.id}/b.png`),
              imageNode('c', `${imageKey(created.id, 'nested')}/c.png`),
              imageNode('d', `/api/mindmaps/images/${userId}/${created.id}/d`),
              imageNode(
                'e',
                `https://cdn.example.com/${imageKey(created.id, 'e.png')}`
              ),
              imageNode('f', 'uploads/f.png'),
            ],
            edges: [],
          },
        });

      await repo.update(created.id, userId, {
        data: { nodes: [], edges: [] },
      });

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({ user_id: userId })
      ).toEqual([]);
    });

    it('update queues no more than the per-map cap of removed images', async () => {
      const { repo, created } = await newMap();
      const removed = ['x.png', 'y.png', 'z.png'].map((file) =>
        imageKey(created.id, file)
      );
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert(
        Array.from({ length: MAX_QUEUED_IMAGES_PER_MAP - 1 }, (_, index) => ({
          mindmap_id: created.id,
          user_id: userId,
          object_key: imageKey(created.id, `queued-${index}.png`),
        }))
      );
      await repo.update(created.id, userId, {
        data: {
          nodes: removed.map((key, index) => imageNode(`n${index}`, key)),
          edges: [],
        },
      });

      await repo.update(created.id, userId, { data: { nodes: [], edges: [] } });

      const queued = await queuedImages(created.id);
      expect(queued).toHaveLength(MAX_QUEUED_IMAGES_PER_MAP);
      expect(queued.filter((key) => removed.includes(key))).toEqual([
        removed[0],
      ]);
    });

    it('update at the per-map cap still restarts the wait of an image queued before', async () => {
      const { repo, created } = await newMap();
      const image = imageKey(created.id, 'again.png');
      const before = new Date('2026-01-01T00:00:00.000Z');
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert([
        {
          mindmap_id: created.id,
          user_id: userId,
          object_key: image,
          created_at: before,
        },
        ...Array.from(
          { length: MAX_QUEUED_IMAGES_PER_MAP - 1 },
          (_, index) => ({
            mindmap_id: created.id,
            user_id: userId,
            object_key: imageKey(created.id, `queued-${index}.png`),
          })
        ),
      ]);
      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('n0', image)], edges: [] },
      });

      await repo.update(created.id, userId, { data: { nodes: [], edges: [] } });

      const row = await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .where({ object_key: image })
        .first('created_at');
      expect(row.created_at.getTime()).toBeGreaterThan(before.getTime());
    });

    it('update restarts the wait when an image is removed again', async () => {
      const { repo, created } = await newMap();
      const image = imageKey(created.id, 'again.png');
      const longAgo = new Date('2026-01-01T00:00:00.000Z');
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: created.id,
        user_id: userId,
        object_key: image,
        created_at: longAgo,
      });
      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('a', image)], edges: [] },
      });

      await repo.update(created.id, userId, {
        data: { nodes: [], edges: [] },
      });

      const row = await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .where({ object_key: image })
        .first();
      expect(row.created_at.getTime()).toBeGreaterThan(longAgo.getTime());
    });

    it('delete queues the whole map when single images are already queued', async () => {
      const { repo, created } = await newMap();
      const image = imageKey(created.id, 'a.png');
      await repo.update(created.id, userId, {
        data: { nodes: [imageNode('a', image)], edges: [] },
      });
      await repo.update(created.id, userId, {
        data: { nodes: [], edges: [] },
      });

      await expect(repo.delete(created.id, userId)).resolves.toBe(created.id);

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ mindmap_id: created.id })
          .orderBy('id')
          .select('object_key')
      ).toEqual([{ object_key: image }, { object_key: null }]);
    });

    it('countByUserId returns 1 after one create', async () => {
      const repo = new MindmapRepository(db);
      await repo.create({
        user_id: userId,
        title: 'One',
        data: { nodes: [], edges: [] },
      });

      expect(await repo.countByUserId(userId)).toBe(1);
    });

    it('countByUserId returns 2 after two creates', async () => {
      const repo = new MindmapRepository(db);
      await repo.create({
        user_id: userId,
        title: 'One',
        data: { nodes: [], edges: [] },
      });
      await repo.create({
        user_id: userId,
        title: 'Two',
        data: { nodes: [], edges: [] },
      });

      expect(await repo.countByUserId(userId)).toBe(2);
    });

    it('cascade: deleting the user removes their mindmaps', async () => {
      const repo = new MindmapRepository(db);
      const created = await repo.create({
        user_id: userId,
        title: 'Cascade me',
        data: { nodes: [], edges: [] },
      });

      await db('users').where({ id: userId }).del();

      const found = await db('mindmaps').where({ id: created.id }).first();
      expect(found).toBeUndefined();
    });
  }
);
