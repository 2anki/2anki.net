import knex from 'knex';

import { pendingSourceIdsQuery } from './AnkifySyncConflictsRepository';

describe('AnkifySyncConflictsRepository.pendingSourceIds generated SQL', () => {
  it('reads the pending conflicts of a client for a set of source ids in one query', () => {
    const pg = knex({ client: 'pg' });

    const sql = pendingSourceIdsQuery(pg, 7, ['block-a', 'block-b']).toString();

    expect(sql).toBe(
      'select distinct "source_id" from "ankify_sync_conflicts" where "ankify_client_id" = 7 and "status" = \'pending\' and "source_id" in (\'block-a\', \'block-b\')'
    );
  });
});
