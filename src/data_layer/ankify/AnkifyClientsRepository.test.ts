import knex from 'knex';

import { AnkifyClientsRepository } from './AnkifyClientsRepository';

describe('AnkifyClientsRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new AnkifyClientsRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('replaces the container only on the active row that still holds the container it read', () => {
    const { sql, bindings } = repository
      .buildReplaceContainerQuery(5, 'container-old', {
        container_id: 'container-new',
        container_name: 'fresh',
        anki_connect_api_key: 'key',
      })
      .toSQL();

    expect(sql).toBe(
      'update "ankify_clients" set "container_id" = ?, "container_name" = ?, "anki_connect_api_key" = ?, "last_active_at" = CURRENT_TIMESTAMP where "id" = ? and "status" = ? and "container_id" = ?'
    );
    expect(bindings).toEqual([
      'container-new',
      'fresh',
      'key',
      5,
      'active',
      'container-old',
    ]);
  });

  it('deletes a client row only while it still holds the container it read', () => {
    const { sql, bindings } = repository
      .buildDeleteByIdAndContainerQuery(5, 'container-old')
      .toSQL();

    expect(sql).toBe(
      'delete from "ankify_clients" where "id" = ? and "container_id" = ?'
    );
    expect(bindings).toEqual([5, 'container-old']);
  });
});
