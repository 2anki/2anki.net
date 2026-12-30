import knex from 'knex';

import DownloadRepository from './DownloadRepository';

describe('DownloadRepository.findOwnedFiles generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new DownloadRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('reads the key and filename of the owner uploads among the keys', () => {
    const { sql, bindings } = repository
      .findOwnedFilesQuery('42', ['a.apkg', 'b.apkg'])
      .toSQL();

    expect(sql).toBe(
      'select "key", "filename" from "uploads" where "owner" = ? and "key" in (?, ?)'
    );
    expect(bindings).toEqual(['42', 'a.apkg', 'b.apkg']);
  });
});
