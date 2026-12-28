import Knex, { Knex as KnexType } from 'knex';
import { randomUUID } from 'node:crypto';

import KnexConfig from '../../KnexConfig';
import { MindmapRepository } from '../../data_layer/MindmapRepository';
import { MINDMAP_STORAGE_CLEANUPS_TABLE } from '../../data_layer/MindmapStorageCleanupRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { MindmapData } from './MindmapData';
import { UpdateMindmapUseCase } from './UpdateMindmapUseCase';

const SAMPLE_HASH = 'bcrypt-test-fixture';
const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'UpdateMindmapUseCase — an image whose link could not be made',
  () => {
    const db = Knex(KnexConfig);
    let trx: KnexType.Transaction;
    let userId: UsersId;

    beforeEach(async () => {
      trx = await db.transaction();
      const rows = await trx('users')
        .insert({
          name: 'mindmap-missing-image-owner',
          email: `mindmap-missing-${randomUUID()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      userId = rows[0].id as UsersId;
    });

    afterEach(async () => {
      await trx.rollback();
    });

    afterAll(() => db.destroy());

    async function storedMap(files: string[]) {
      const repo = new MindmapRepository(trx);
      const map = await repo.create({ user_id: userId, title: 'Map' });
      const keys = files.map((file) => `mindmaps/${userId}/${map.id}/${file}`);
      await repo.update(map.id, userId, {
        data: {
          nodes: keys.map((key, index) => ({
            id: `n${index}`,
            label: `n${index}`,
            image: { url: key, width: 10, height: 20 },
          })),
          edges: [],
        },
      });
      return { repo, mapId: map.id, keys };
    }

    function save(
      repo: MindmapRepository,
      mapId: MindmapsId,
      data: MindmapData
    ) {
      return new UpdateMindmapUseCase(repo).execute({
        id: mapId,
        userId,
        data,
        user: { patreon: true },
        subscriptions: [],
        isPaying: true,
      });
    }

    function queuedKeys() {
      return trx(MINDMAP_STORAGE_CLEANUPS_TABLE)
        .where({ user_id: userId })
        .pluck('object_key');
    }

    async function storedImageOf(mapId: MindmapsId, nodeId: string) {
      const row = await trx('mindmaps').where({ id: mapId }).first();
      const data = row.data as MindmapData;
      return data.nodes.find((node) => node.id === nodeId)?.image;
    }

    it('keeps the stored key and queues nothing when the editor sends the image back as missing', async () => {
      const { repo, mapId, keys } = await storedMap(['photo.png']);

      await save(repo, mapId, {
        nodes: [
          {
            id: 'n0',
            label: 'n0',
            image: { url: null, width: 10, height: 20, missing: true },
          },
        ],
        edges: [],
      });

      expect(await queuedKeys()).toEqual([]);
      expect(await storedImageOf(mapId, 'n0')).toEqual({
        url: keys[0],
        width: 10,
        height: 20,
      });
    });

    it('still queues the image of a node whose image was dropped', async () => {
      const { repo, mapId, keys } = await storedMap(['gone.png']);

      await save(repo, mapId, {
        nodes: [{ id: 'n0', label: 'n0' }],
        edges: [],
      });

      expect(await queuedKeys()).toEqual(keys);
    });

    it('does not lend one node’s key to another node sent back as missing', async () => {
      const { repo, mapId, keys } = await storedMap(['first.png']);

      await save(repo, mapId, {
        nodes: [
          {
            id: 'other',
            label: 'other',
            image: { url: null, width: 10, height: 20, missing: true },
          },
        ],
        edges: [],
      });

      expect(await queuedKeys()).toEqual(keys);
      expect(await storedImageOf(mapId, 'other')).toEqual({
        url: null,
        width: 10,
        height: 20,
        missing: true,
      });
    });
  }
);
