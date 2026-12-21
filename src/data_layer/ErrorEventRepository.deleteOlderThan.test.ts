import { vi } from 'vitest';
import type { Knex } from 'knex';
import { ErrorEventRepository } from './ErrorEventRepository';

function makeDatabase(deleted: number) {
  const del = vi.fn().mockResolvedValue(deleted);
  const where = vi.fn().mockReturnValue({ del });
  const raw = vi.fn().mockReturnValue('<cutoff>');
  const table = vi.fn().mockReturnValue({ where });
  const database = Object.assign(table, { raw }) as unknown as Knex;
  return { database, table, where, del, raw };
}

describe('ErrorEventRepository.deleteOlderThan', () => {
  it('deletes only error_events rows created before the cutoff', async () => {
    const { database, table, where, del } = makeDatabase(3);

    const removed = await new ErrorEventRepository(database).deleteOlderThan(
      30
    );

    expect(removed).toBe(3);
    expect(table).toHaveBeenCalledWith('error_events');
    expect(where).toHaveBeenCalledWith('created_at', '<', '<cutoff>');
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('binds the day count instead of concatenating it into the SQL', async () => {
    const { database, raw } = makeDatabase(0);

    await new ErrorEventRepository(database).deleteOlderThan(30);

    expect(raw).toHaveBeenCalledWith('NOW() - make_interval(days => ?)', [30]);
  });

  it('never touches the resolutions table', async () => {
    const { database, table } = makeDatabase(0);

    await new ErrorEventRepository(database).deleteOlderThan(30);

    expect(table).not.toHaveBeenCalledWith('error_resolutions');
  });
});
