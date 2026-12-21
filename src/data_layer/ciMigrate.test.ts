import {
  type CiServiceTarget,
  type ConnectedDatabaseIdentity,
  type RawCiConnection,
  CI_IDENTITY_QUERY,
  CI_KNEX_SERVER_VERSION,
  UnsafeTestDatabaseError,
} from './ciDatabaseGuard';
import {
  type CiMigrationHandle,
  migrateCiDatabase,
  openCiKnex,
  openCiTestDatabase,
  runCiMigration,
} from './ciMigrate';
import { emptyDatabaseMigrationSource } from './ciMigrationOrder';

const RUN_DATABASE = 'ci_9876543210_1';
const SYSTEM_IDENTIFIER = '7412345678901234567';
const CI_URL = `postgresql://ci:ci@127.0.0.1:32768/${RUN_DATABASE}`;
const CI_ENV = {
  RUN_PG_TESTS: 'true',
  GITHUB_ACTIONS: 'true',
  CI: 'true',
  GITHUB_RUN_ID: '9876543210',
  GITHUB_RUN_ATTEMPT: '1',
  CI_PG_SYSTEM_IDENTIFIER: SYSTEM_IDENTIFIER,
  DATABASE_URL: CI_URL,
};
const FRESH_SERVICE: ConnectedDatabaseIdentity = {
  database: RUN_DATABASE,
  user_name: 'ci',
  server_version_num: '140019',
  in_recovery: false,
  system_identifier: SYSTEM_IDENTIFIER,
  uptime_seconds: 45,
  has_migrations_table: false,
  has_users_table: false,
  databases: ['postgres', 'template0', 'template1', RUN_DATABASE],
  roles: ['ci'],
};
const MIGRATED_SERVICE: ConnectedDatabaseIdentity = {
  ...FRESH_SERVICE,
  has_migrations_table: true,
  has_users_table: true,
};
const APPLIED_MIGRATIONS = 3;

type Env = Record<string, string | undefined>;

const REFUSED_ENVIRONMENTS: [string, Env][] = [
  ['DATABASE_URL is missing', { ...CI_ENV, DATABASE_URL: undefined }],
  [
    'DATABASE_URL is a production-like host',
    {
      ...CI_ENV,
      DATABASE_URL: `postgresql://ci:ci@prod-db.internal:32768/${RUN_DATABASE}`,
    },
  ],
  [
    'the port is 5432',
    { ...CI_ENV, DATABASE_URL: CI_URL.replace('32768', '5432') },
  ],
  [
    'the host is localhost',
    { ...CI_ENV, DATABASE_URL: CI_URL.replace('127.0.0.1', 'localhost') },
  ],
  [
    'the host is ::1',
    { ...CI_ENV, DATABASE_URL: CI_URL.replace('127.0.0.1', '[::1]') },
  ],
  [
    'the URL carries a query',
    { ...CI_ENV, DATABASE_URL: `${CI_URL}?sslmode=disable` },
  ],
  ['the URL carries a fragment', { ...CI_ENV, DATABASE_URL: `${CI_URL}#x` }],
  ['the URL ends in whitespace', { ...CI_ENV, DATABASE_URL: `${CI_URL} ` }],
  [
    'the database is not this run',
    { ...CI_ENV, DATABASE_URL: CI_URL.replace(RUN_DATABASE, 'ci') },
  ],
  ['PGOPTIONS is set', { ...CI_ENV, PGOPTIONS: '-csearch_path=evil' }],
  ['PGSSLMODE is set', { ...CI_ENV, PGSSLMODE: 'disable' }],
  ['GITHUB_RUN_ID is missing', { ...CI_ENV, GITHUB_RUN_ID: undefined }],
  ['GITHUB_RUN_ID is odd', { ...CI_ENV, GITHUB_RUN_ID: '12a' }],
  [
    'GITHUB_RUN_ATTEMPT is missing',
    { ...CI_ENV, GITHUB_RUN_ATTEMPT: undefined },
  ],
  [
    'CI_PG_SYSTEM_IDENTIFIER is missing',
    { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: undefined },
  ],
  ['RUN_PG_TESTS is missing', { ...CI_ENV, RUN_PG_TESTS: undefined }],
  ['GITHUB_ACTIONS is missing', { ...CI_ENV, GITHUB_ACTIONS: undefined }],
  ['CI is missing', { ...CI_ENV, CI: undefined }],
];

const WRONG_SERVICES: [string, Partial<ConnectedDatabaseIdentity> | null][] = [
  ['no identity row', null],
  ['another system_identifier', { system_identifier: '1234' }],
  ['another database', { database: 'ci' }],
  ['a replica', { in_recovery: true }],
  ['another role', { user_name: 'postgres' }],
  ['a stale postmaster', { uptime_seconds: 86_400 }],
  ['another server version', { server_version_num: '160002' }],
  ['an extra database', { databases: [...FRESH_SERVICE.databases, 'n'] }],
  ['an extra role', { roles: ['ci', 'app_user'] }],
];

function withChange(
  base: ConnectedDatabaseIdentity,
  change: Partial<ConnectedDatabaseIdentity> | null
): ConnectedDatabaseIdentity | undefined {
  if (change == null) {
    return undefined;
  }
  return { ...base, ...change };
}

interface FakeDatabase {
  readIdentity?: () => Promise<ConnectedDatabaseIdentity | undefined>;
  migrateToLatest?: () => Promise<number>;
  destroy?: () => Promise<void>;
}

interface RecordingHandle extends CiMigrationHandle {
  write(): Promise<void>;
}

function recordingOpen(
  events: string[],
  identity: ConnectedDatabaseIdentity,
  fake: FakeDatabase = {}
) {
  const readIdentity = fake.readIdentity ?? (async () => identity);
  const migrateToLatest =
    fake.migrateToLatest ?? (async () => APPLIED_MIGRATIONS);
  const destroy = fake.destroy ?? (async () => undefined);
  return (target: CiServiceTarget): RecordingHandle => {
    events.push(`open ${target.connection}`);
    return {
      readIdentity: async () => {
        events.push('identity');
        return readIdentity();
      },
      migrateToLatest: async () => {
        events.push('migrate');
        return migrateToLatest();
      },
      write: async () => {
        events.push('write');
      },
      destroy: async () => {
        events.push('destroy');
        return destroy();
      },
    };
  };
}

describe('migrateCiDatabase', () => {
  it.each(REFUSED_ENVIRONMENTS)(
    'never opens a connection when %s',
    async (_label, env) => {
      const events: string[] = [];

      const migrating = migrateCiDatabase(
        env,
        recordingOpen(events, FRESH_SERVICE)
      );

      await expect(migrating).rejects.toThrow(UnsafeTestDatabaseError);
      expect(events).toEqual([]);
    }
  );

  it('opens the run URL once, verifies, migrates, then closes', async () => {
    const events: string[] = [];

    const applied = await migrateCiDatabase(
      CI_ENV,
      recordingOpen(events, FRESH_SERVICE)
    );

    expect(applied).toBe(APPLIED_MIGRATIONS);
    expect(events).toEqual([
      `open ${CI_URL}`,
      'identity',
      'migrate',
      'destroy',
    ]);
  });

  it.each(WRONG_SERVICES)(
    'never migrates and closes when the server reports %s',
    async (_label, change) => {
      const events: string[] = [];
      const open = recordingOpen(events, FRESH_SERVICE, {
        readIdentity: async () => withChange(FRESH_SERVICE, change),
      });

      await expect(migrateCiDatabase(CI_ENV, open)).rejects.toThrow(
        UnsafeTestDatabaseError
      );
      expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
    }
  );

  it.each<[string, Partial<ConnectedDatabaseIdentity>]>([
    ['knex_migrations already exists', { has_migrations_table: true }],
    ['users already exists', { has_users_table: true }],
  ])('never migrates when %s', async (_label, change) => {
    const events: string[] = [];
    const open = recordingOpen(events, { ...FRESH_SERVICE, ...change });

    await expect(migrateCiDatabase(CI_ENV, open)).rejects.toThrow(
      UnsafeTestDatabaseError
    );
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('never migrates and still closes when the identity query fails', async () => {
    const events: string[] = [];
    const queryError = new Error('identity query failed');
    const open = recordingOpen(events, FRESH_SERVICE, {
      readIdentity: async () => {
        throw queryError;
      },
    });

    await expect(migrateCiDatabase(CI_ENV, open)).rejects.toBe(queryError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('closes the connection and rejects when a migration fails', async () => {
    const events: string[] = [];
    const migrationError = new Error('migration failed');
    const open = recordingOpen(events, FRESH_SERVICE, {
      migrateToLatest: async () => {
        throw migrationError;
      },
    });

    await expect(migrateCiDatabase(CI_ENV, open)).rejects.toBe(migrationError);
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
    const open = recordingOpen(events, FRESH_SERVICE, {
      destroy: async () => {
        throw destroyError;
      },
    });

    await expect(migrateCiDatabase(CI_ENV, open)).rejects.toBe(destroyError);
    expect(events).toEqual([
      `open ${CI_URL}`,
      'identity',
      'migrate',
      'destroy',
    ]);
  });

  it.each<[string, FakeDatabase, string]>([
    [
      'the identity check',
      { readIdentity: async () => ({ ...FRESH_SERVICE, in_recovery: true }) },
      'the connected server is a replica',
    ],
    [
      'the migration',
      {
        migrateToLatest: async () => {
          throw new UnsafeTestDatabaseError('migration stand-in');
        },
      },
      'migration stand-in',
    ],
  ])(
    'keeps the reason from %s when closing also fails',
    async (_label, fake, rule) => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
      const open = recordingOpen([], FRESH_SERVICE, {
        ...fake,
        destroy: async () => {
          throw new Error('destroy failed');
        },
      });

      await expect(migrateCiDatabase(CI_ENV, open)).rejects.toMatchObject({
        name: 'UnsafeTestDatabaseError',
        rule,
      });
      errorLog.mockRestore();
    }
  );
});

describe('openCiTestDatabase', () => {
  async function openThenWrite(
    env: Env,
    open: ReturnType<typeof recordingOpen>
  ) {
    const handle = await openCiTestDatabase(env, open);
    await handle.write();
    return handle;
  }

  it('verifies the migrated service before the first test write', async () => {
    const events: string[] = [];

    await openThenWrite(CI_ENV, recordingOpen(events, MIGRATED_SERVICE));

    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'write']);
  });

  it.each(REFUSED_ENVIRONMENTS)(
    'never opens a connection when %s',
    async (_label, env) => {
      const events: string[] = [];

      await expect(
        openThenWrite(env, recordingOpen(events, MIGRATED_SERVICE))
      ).rejects.toThrow(UnsafeTestDatabaseError);
      expect(events).toEqual([]);
    }
  );

  it.each([
    ...WRONG_SERVICES,
    ['an unmigrated cluster', { has_migrations_table: false }],
    ['a cluster without users', { has_users_table: false }],
  ] as [string, Partial<ConnectedDatabaseIdentity> | null][])(
    'never writes and closes when the server reports %s',
    async (_label, change) => {
      const events: string[] = [];
      const open = recordingOpen(events, MIGRATED_SERVICE, {
        readIdentity: async () => withChange(MIGRATED_SERVICE, change),
      });

      await expect(openThenWrite(CI_ENV, open)).rejects.toThrow(
        UnsafeTestDatabaseError
      );
      expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
    }
  );

  it('keeps the refusal when closing also fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const open = recordingOpen([], MIGRATED_SERVICE, {
      readIdentity: async () => ({ ...MIGRATED_SERVICE, database: 'n' }),
      destroy: async () => {
        throw new Error('destroy failed');
      },
    });

    await expect(openThenWrite(CI_ENV, open)).rejects.toMatchObject({
      name: 'UnsafeTestDatabaseError',
      rule: 'the connected database is not the one named for this run',
    });
    errorLog.mockRestore();
  });
});

describe('runCiMigration', () => {
  function fakeLog() {
    return { info: vi.fn(), error: vi.fn() };
  }

  it('returns 0 and reports the applied count', async () => {
    const log = fakeLog();

    const exitCode = await runCiMigration(
      CI_ENV,
      recordingOpen([], FRESH_SERVICE),
      log
    );

    expect(exitCode).toBe(0);
    expect(log.info).toHaveBeenCalledWith(
      `[ci-migrate] applied ${APPLIED_MIGRATIONS} migrations`
    );
  });

  it('returns 1 without the URL or password when the guard refuses', async () => {
    const log = fakeLog();
    const url = 'postgresql://ci:hunter2-secret@prod-db.internal:5432/n';

    const exitCode = await runCiMigration(
      { ...CI_ENV, DATABASE_URL: url },
      recordingOpen([], FRESH_SERVICE),
      log
    );

    expect(exitCode).toBe(1);
    expect(log.error).toHaveBeenCalledTimes(1);
    const message = String(log.error.mock.calls[0][0]);
    expect(message).toContain('UnsafeTestDatabaseError');
    expect(message).not.toContain('hunter2-secret');
    expect(message).not.toContain(url);
  });
});

describe('openCiKnex', () => {
  const target: CiServiceTarget = {
    connection: CI_URL,
    database: RUN_DATABASE,
    systemIdentifier: SYSTEM_IDENTIFIER,
  };

  it('builds a client for the run URL with a pinned version and a per-connection check', async () => {
    const handle = openCiKnex(target);
    const { config } = handle.database.client;
    const connection = config.connection as Record<string, unknown>;

    try {
      expect(connection).toEqual({
        host: '127.0.0.1',
        port: '32768',
        database: RUN_DATABASE,
        user: 'ci',
      });
      expect(connection.password).toBe('ci');
      expect(config.version).toBe(CI_KNEX_SERVER_VERSION);
      expect(typeof config.pool?.afterCreate).toBe('function');
    } finally {
      await handle.destroy();
    }
  });

  it('migrates in empty-database order, not from the migrations directory', async () => {
    const handle = openCiKnex(target);
    const migrations = handle.database.client.config.migrations;

    try {
      expect(migrations?.directory).toBeUndefined();
      expect(migrations?.tableName).toBe('knex_migrations');
      expect(await migrations?.migrationSource?.getMigrations([])).toEqual(
        await emptyDatabaseMigrationSource().getMigrations([])
      );
    } finally {
      await handle.destroy();
    }
  });

  it('ends a new connection that reports another cluster', async () => {
    const handle = openCiKnex(target);
    const events: string[] = [];
    const connection: RawCiConnection = {
      query: async (sql) => {
        events.push(sql === CI_IDENTITY_QUERY ? 'identity' : 'other');
        return { rows: [{ ...MIGRATED_SERVICE, system_identifier: '1' }] };
      },
      end: async () => {
        events.push('end');
      },
    };

    const afterCreate = handle.database.client.config.pool?.afterCreate;

    try {
      const error = await new Promise((resolve) => {
        afterCreate?.(connection, resolve);
      });

      expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
      expect(events).toEqual(['identity', 'end']);
    } finally {
      await handle.destroy();
    }
  });
});
