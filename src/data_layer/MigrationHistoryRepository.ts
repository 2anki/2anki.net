import type { Knex } from 'knex';

import { BOOT_MIGRATIONS_TABLE } from './migrationDrift';

export class MigrationHistoryRepository {
  constructor(private readonly database: Knex) {}

  async appliedAt(name: string): Promise<Date | null> {
    const row = await this.database(BOOT_MIGRATIONS_TABLE)
      .where({ name })
      .first('migration_time');
    if (row?.migration_time == null) {
      return null;
    }
    return new Date(row.migration_time);
  }
}
