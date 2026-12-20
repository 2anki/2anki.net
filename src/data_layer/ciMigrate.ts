import knex, { Knex } from 'knex';

import KnexConfig from '../KnexConfig';
import {
  type CiDatabaseHandle,
  type GuardEnv,
  CI_IDENTITY_QUERY,
  openVerifiedCiDatabase,
} from './ciDatabaseGuard';

export interface CiMigrationHandle extends CiDatabaseHandle {
  migrateToLatest(): Promise<number>;
}

export interface CiKnexHandle extends CiMigrationHandle {
  database: Knex;
}

export function openCiKnex(connection: string): CiKnexHandle {
  const database = knex({ ...KnexConfig, connection });
  return {
    database,
    readIdentity: async () => {
      const result = await database.raw(CI_IDENTITY_QUERY);
      return result.rows[0];
    },
    migrateToLatest: async () => {
      const [, applied]: [number, string[]] = await database.migrate.latest();
      return applied.length;
    },
    destroy: () => database.destroy(),
  };
}

export async function migrateCiDatabase(
  env: GuardEnv,
  open: (connection: string) => CiMigrationHandle
): Promise<number> {
  const handle = await openVerifiedCiDatabase(env, open);
  try {
    return await handle.migrateToLatest();
  } finally {
    await handle.destroy();
  }
}
