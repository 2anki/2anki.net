import knex, { Knex } from 'knex';

import KnexConfig from '../KnexConfig';
import {
  type CiDatabaseHandle,
  type CiServiceTarget,
  type GuardEnv,
  CI_IDENTITY_QUERY,
  CI_KNEX_SERVER_VERSION,
  failAfterClosing,
  openVerifiedCiDatabase,
  verifyEachConnection,
} from './ciDatabaseGuard';
import { emptyDatabaseMigrationSource } from './ciMigrationOrder';

export interface CiMigrationHandle extends CiDatabaseHandle {
  migrateToLatest(): Promise<number>;
}

export interface CiKnexHandle extends CiMigrationHandle {
  database: Knex;
}

type CiLog = Pick<Console, 'info' | 'error'>;

export function openCiKnex(target: CiServiceTarget): CiKnexHandle {
  const database = knex({
    ...KnexConfig,
    connection: target.connection,
    version: CI_KNEX_SERVER_VERSION,
    pool: { ...KnexConfig.pool, afterCreate: verifyEachConnection(target) },
    migrations: {
      tableName: KnexConfig.migrations?.tableName,
      migrationSource: emptyDatabaseMigrationSource(),
    },
  });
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
  open: (target: CiServiceTarget) => CiMigrationHandle
): Promise<number> {
  const handle = await openVerifiedCiDatabase(env, 'before-migrate', open);
  let applied: number;
  try {
    applied = await handle.migrateToLatest();
  } catch (failure) {
    return failAfterClosing(handle, failure);
  }
  await handle.destroy();
  return applied;
}

export function openCiTestDatabase<T extends CiDatabaseHandle>(
  env: GuardEnv,
  open: (target: CiServiceTarget) => T
): Promise<T> {
  return openVerifiedCiDatabase(env, 'before-test-writes', open);
}

function describeFailure(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? `${error.name}: ${error.message}`;
  }
  return 'a non-Error value was thrown';
}

export async function runCiMigration(
  env: GuardEnv,
  open: (target: CiServiceTarget) => CiMigrationHandle,
  log: CiLog
): Promise<number> {
  try {
    const applied = await migrateCiDatabase(env, open);
    log.info(`[ci-migrate] applied ${applied} migrations`);
    return 0;
  } catch (error) {
    log.error(`[ci-migrate] failed: ${describeFailure(error)}`);
    return 1;
  }
}

if (require.main === module) {
  void runCiMigration(process.env, openCiKnex, console).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
