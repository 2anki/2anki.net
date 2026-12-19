import knex from 'knex';

import { findBySourceIdsQuery } from './AnkifySyncMappingsRepository';

describe('AnkifySyncMappingsRepository.findBySourceIds generated SQL', () => {
  it('reads every mapping of a client for a set of source ids in one query', () => {
    const pg = knex({ client: 'pg' });

    const sql = findBySourceIdsQuery(pg, 7, ['block-a', 'block-b']).toString();

    expect(sql).toBe(
      'select * from "ankify_sync_mappings" where "ankify_client_id" = 7 and "source_id" in (\'block-a\', \'block-b\')'
    );
  });
});
