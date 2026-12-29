import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';
import { deleteNonSubScriberUploadsInDatabase } from './deleteNonSubScriberUploadsInDatabase';
import type StorageHandler from '../../StorageHandler';

function makeDb(rows: { key: string; source: string }[]) {
  const deleteWhere = vi.fn().mockResolvedValue(1);
  const dbFn = vi.fn().mockReturnValue({
    delete: vi.fn().mockReturnValue({ where: deleteWhere }),
    count: vi.fn().mockReturnValue({
      first: vi.fn().mockResolvedValue({ count: 1000 }),
    }),
    where: vi.fn().mockReturnValue({
      whereNull: vi.fn().mockReturnValue({
        update: vi.fn().mockResolvedValue(0),
      }),
    }),
  });
  Object.assign(dbFn, {
    raw: vi.fn().mockResolvedValue({ rows }),
    fn: { now: vi.fn().mockReturnValue('now()') },
  });
  return { db: dbFn as unknown as Knex, deleteWhere };
}

describe('deleteNonSubScriberUploadsInDatabase with a saved mind-map deck', () => {
  it('removes a free user mind-map deck like any other free upload, because the sweep never filters on source', async () => {
    const { db, deleteWhere } = makeDb([
      { key: '7-1735480000000-saved.apkg', source: 'mindmap' },
    ]);
    const storage = { delete: vi.fn().mockResolvedValue(true) };

    await deleteNonSubScriberUploadsInDatabase(
      db,
      storage as unknown as StorageHandler
    );

    const [sql] = (db.raw as unknown as Mock).mock.calls[0] as [string];
    expect(sql).not.toMatch(/source/i);
    expect(sql).toContain('WHERE u.patreon = false');
    expect(storage.delete).toHaveBeenCalledWith('7-1735480000000-saved.apkg');
    expect(deleteWhere).toHaveBeenCalledWith(
      'key',
      '7-1735480000000-saved.apkg'
    );
  });
});
