import {
  type ConnectedDatabaseIdentity,
  UnsafeTestDatabaseError,
} from './ciDatabaseGuard';
import { type CiMigrationHandle, migrateCiDatabase } from './ciMigrate';

const CI_URL = 'postgresql://ci:ci@localhost:5432/ci';
const CI_ENV = {
  RUN_PG_TESTS: 'true',
  GITHUB_ACTIONS: 'true',
  CI: 'true',
  DATABASE_URL: CI_URL,
};
const PRIMARY_CI: ConnectedDatabaseIdentity = {
  database: 'ci',
  in_recovery: false,
};
const APPLIED_MIGRATIONS = 3;

interface FakeDatabase {
  readIdentity?: () => Promise<ConnectedDatabaseIdentity | undefined>;
  migrateToLatest?: () => Promise<number>;
  destroy?: () => Promise<void>;
}

function recordingOpen(events: string[], fake: FakeDatabase = {}) {
  const readIdentity = fake.readIdentity ?? (async () => PRIMARY_CI);
  const migrateToLatest =
    fake.migrateToLatest ?? (async () => APPLIED_MIGRATIONS);
  const destroy = fake.destroy ?? (async () => undefined);
  return (connection: string): CiMigrationHandle => {
    events.push(`open ${connection}`);
    return {
      readIdentity: async () => {
        events.push('identity');
        return readIdentity();
      },
      migrateToLatest: async () => {
        events.push('migrate');
        return migrateToLatest();
      },
      destroy: async () => {
        events.push('destroy');
        return destroy();
      },
    };
  };
}

describe('migrateCiDatabase', () => {
  it.each<[string, Record<string, string | undefined>]>([
    ['DATABASE_URL is missing', { ...CI_ENV, DATABASE_URL: undefined }],
    [
      'DATABASE_URL is a production-like host',
      {
        ...CI_ENV,
        DATABASE_URL: 'postgresql://ci:ci@prod-db.internal:5432/ci',
      },
    ],
    [
      'DATABASE_URL names another database',
      { ...CI_ENV, DATABASE_URL: 'postgresql://ci:ci@localhost:5432/n' },
    ],
    ['RUN_PG_TESTS is missing', { ...CI_ENV, RUN_PG_TESTS: undefined }],
    ['GITHUB_ACTIONS is missing', { ...CI_ENV, GITHUB_ACTIONS: undefined }],
    ['CI is missing', { ...CI_ENV, CI: undefined }],
  ])('never opens a connection when %s', async (_label, env) => {
    const events: string[] = [];

    const migrating = migrateCiDatabase(env, recordingOpen(events));

    await expect(migrating).rejects.toThrow(UnsafeTestDatabaseError);
    expect(events).toEqual([]);
  });

  it('opens the guarded URL once, checks identity, migrates, then closes', async () => {
    const events: string[] = [];

    const applied = await migrateCiDatabase(CI_ENV, recordingOpen(events));

    expect(applied).toBe(APPLIED_MIGRATIONS);
    expect(events).toEqual([
      `open ${CI_URL}`,
      'identity',
      'migrate',
      'destroy',
    ]);
  });

  it.each<[string, ConnectedDatabaseIdentity | undefined]>([
    ['no identity row', undefined],
    ['a database called ci2', { database: 'ci2', in_recovery: false }],
    ['a replica', { database: 'ci', in_recovery: true }],
  ])('never migrates when the server reports %s', async (_label, identity) => {
    const events: string[] = [];
    const open = recordingOpen(events, { readIdentity: async () => identity });

    const migrating = migrateCiDatabase(CI_ENV, open);

    await expect(migrating).rejects.toThrow(UnsafeTestDatabaseError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('never migrates and still closes when the identity query fails', async () => {
    const events: string[] = [];
    const queryError = new Error('identity query failed');
    const open = recordingOpen(events, {
      readIdentity: async () => {
        throw queryError;
      },
    });

    const migrating = migrateCiDatabase(CI_ENV, open);

    await expect(migrating).rejects.toBe(queryError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('closes the connection and rejects when a migration fails', async () => {
    const events: string[] = [];
    const migrationError = new Error('migration failed');
    const open = recordingOpen(events, {
      migrateToLatest: async () => {
        throw migrationError;
      },
    });

    const migrating = migrateCiDatabase(CI_ENV, open);

    await expect(migrating).rejects.toBe(migrationError);
    expect(events).toEqual([
      `open ${CI_URL}`,
      'identity',
      'migrate',
      'destroy',
    ]);
  });

  it('rejects when closing the connection fails after migrating', async () => {
    const events: string[] = [];
    const destroyError = new Error('destroy failed');
    const open = recordingOpen(events, {
      destroy: async () => {
        throw destroyError;
      },
    });

    const migrating = migrateCiDatabase(CI_ENV, open);

    await expect(migrating).rejects.toBe(destroyError);
    expect(events).toEqual([
      `open ${CI_URL}`,
      'identity',
      'migrate',
      'destroy',
    ]);
  });

  it('rejects with the close error when the identity check and close both fail', async () => {
    const events: string[] = [];
    const destroyError = new Error('destroy failed');
    const open = recordingOpen(events, {
      readIdentity: async () => ({ database: 'ci', in_recovery: true }),
      destroy: async () => {
        throw destroyError;
      },
    });

    const migrating = migrateCiDatabase(CI_ENV, open);

    await expect(migrating).rejects.toBe(destroyError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });
});
