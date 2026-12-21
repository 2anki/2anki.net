import {
  type CiDatabaseHandle,
  type CiServiceTarget,
  type ConnectedDatabaseIdentity,
  type RawCiConnection,
  CI_IDENTITY_QUERY,
  CI_SERVICE_MAX_AGE_SECONDS,
  openVerifiedCiDatabase,
  requireVerified,
  resolveCiServiceTarget,
  UnsafeTestDatabaseError,
  verifyCiDatabase,
  verifyEachConnection,
} from './ciDatabaseGuard';

const RUN_DATABASE = 'ci_9876543210_2';
const SYSTEM_IDENTIFIER = '7412345678901234567';
const CI_URL = `postgresql://ci:ci@127.0.0.1:49153/${RUN_DATABASE}`;
const CI_ENV = {
  RUN_PG_TESTS: 'true',
  GITHUB_ACTIONS: 'true',
  CI: 'true',
  GITHUB_RUN_ID: '9876543210',
  GITHUB_RUN_ATTEMPT: '2',
  CI_PG_SYSTEM_IDENTIFIER: SYSTEM_IDENTIFIER,
  DATABASE_URL: CI_URL,
};
const TARGET: CiServiceTarget = {
  connection: CI_URL,
  database: RUN_DATABASE,
  systemIdentifier: SYSTEM_IDENTIFIER,
};
const FRESH_SERVICE: ConnectedDatabaseIdentity = {
  database: RUN_DATABASE,
  user_name: 'ci',
  server_version_num: '140019',
  in_recovery: false,
  system_identifier: SYSTEM_IDENTIFIER,
  uptime_seconds: 120,
  has_migrations_table: false,
  has_users_table: false,
  databases: ['postgres', RUN_DATABASE, 'template0', 'template1'],
  roles: ['ci'],
};
const MIGRATED_SERVICE: ConnectedDatabaseIdentity = {
  ...FRESH_SERVICE,
  has_migrations_table: true,
  has_users_table: true,
};

type Env = Record<string, string | undefined>;

const WRONG_IDENTITIES: [string, Partial<ConnectedDatabaseIdentity>][] = [
  ['another system_identifier', { system_identifier: '7412345678901234568' }],
  ['a numeric system_identifier', { system_identifier: 7 as never }],
  ['another database', { database: 'ci' }],
  ['the postgres database', { database: 'postgres' }],
  ['a replica', { in_recovery: true }],
  ['a missing recovery flag', { in_recovery: undefined }],
  ['another role', { user_name: 'postgres' }],
  ['PostgreSQL 15', { server_version_num: '150004' }],
  ['PostgreSQL 13', { server_version_num: '130015' }],
  [
    'a postmaster older than the job',
    { uptime_seconds: CI_SERVICE_MAX_AGE_SECONDS + 1 },
  ],
  ['a postmaster started in the future', { uptime_seconds: -1 }],
  ['an uptime that is not an integer', { uptime_seconds: '120' as never }],
  [
    'an extra database',
    { databases: [...FRESH_SERVICE.databases, 'production'] },
  ],
  [
    'a missing run database',
    { databases: ['postgres', 'template0', 'template1'] },
  ],
  ['an extra role', { roles: ['ci', 'app'] }],
  ['no roles list', { roles: undefined }],
];

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

function recordingOpen(
  events: string[],
  readIdentity: () => Promise<ConnectedDatabaseIdentity | undefined>,
  destroy: () => Promise<void> = async () => undefined
) {
  return (target: CiServiceTarget): CiDatabaseHandle => {
    events.push(`open ${target.connection}`);
    return {
      readIdentity: async () => {
        events.push('identity');
        return readIdentity();
      },
      destroy: async () => {
        events.push('destroy');
        return destroy();
      },
    };
  };
}

describe('resolveCiServiceTarget', () => {
  it('returns the run database, the expected cluster and the URL', () => {
    expect(resolveCiServiceTarget(CI_ENV)).toEqual(TARGET);
  });

  it.each<[string, Env]>([
    ['RUN_PG_TESTS is missing', { ...CI_ENV, RUN_PG_TESTS: undefined }],
    ['RUN_PG_TESTS is TRUE', { ...CI_ENV, RUN_PG_TESTS: 'TRUE' }],
    ['RUN_PG_TESTS is 1', { ...CI_ENV, RUN_PG_TESTS: '1' }],
    ['GITHUB_ACTIONS is missing', { ...CI_ENV, GITHUB_ACTIONS: undefined }],
    ['CI is missing', { ...CI_ENV, CI: undefined }],
    ['PGHOST is set', { ...CI_ENV, PGHOST: '127.0.0.1' }],
    ['PGOPTIONS is set', { ...CI_ENV, PGOPTIONS: '-csearch_path=evil' }],
    ['PGSSLMODE is set', { ...CI_ENV, PGSSLMODE: 'disable' }],
    ['PGAPPNAME is set', { ...CI_ENV, PGAPPNAME: 'x' }],
    ['PGPASSWORD is set to empty', { ...CI_ENV, PGPASSWORD: '' }],
    ['GITHUB_RUN_ID is missing', { ...CI_ENV, GITHUB_RUN_ID: undefined }],
    ['GITHUB_RUN_ID is empty', { ...CI_ENV, GITHUB_RUN_ID: '' }],
    ['GITHUB_RUN_ID is 0', { ...CI_ENV, GITHUB_RUN_ID: '0' }],
    ['GITHUB_RUN_ID has a leading zero', { ...CI_ENV, GITHUB_RUN_ID: '09876' }],
    ['GITHUB_RUN_ID is not a number', { ...CI_ENV, GITHUB_RUN_ID: 'abc' }],
    ['GITHUB_RUN_ID is negative', { ...CI_ENV, GITHUB_RUN_ID: '-1' }],
    ['GITHUB_RUN_ID has a newline', { ...CI_ENV, GITHUB_RUN_ID: '98\n' }],
    ['GITHUB_RUN_ID is too long', { ...CI_ENV, GITHUB_RUN_ID: '1'.repeat(21) }],
    [
      'GITHUB_RUN_ATTEMPT is missing',
      { ...CI_ENV, GITHUB_RUN_ATTEMPT: undefined },
    ],
    ['GITHUB_RUN_ATTEMPT is 0', { ...CI_ENV, GITHUB_RUN_ATTEMPT: '0' }],
    ['GITHUB_RUN_ATTEMPT is 1000', { ...CI_ENV, GITHUB_RUN_ATTEMPT: '1000' }],
    ['GITHUB_RUN_ATTEMPT is a word', { ...CI_ENV, GITHUB_RUN_ATTEMPT: 'two' }],
    [
      'CI_PG_SYSTEM_IDENTIFIER is missing',
      { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: undefined },
    ],
    [
      'CI_PG_SYSTEM_IDENTIFIER is empty',
      { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: '' },
    ],
    [
      'CI_PG_SYSTEM_IDENTIFIER is not a number',
      { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: 'unknown' },
    ],
    [
      'CI_PG_SYSTEM_IDENTIFIER has a leading zero',
      { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: '0741' },
    ],
    [
      'CI_PG_SYSTEM_IDENTIFIER has surrounding whitespace',
      { ...CI_ENV, CI_PG_SYSTEM_IDENTIFIER: ` ${SYSTEM_IDENTIFIER}` },
    ],
  ])('refuses before connecting when %s', (_label, env) => {
    expect(() => resolveCiServiceTarget(env)).toThrow(UnsafeTestDatabaseError);
  });

  it.each<[string, string | undefined]>([
    ['a missing URL', undefined],
    ['an empty URL', ''],
    ['leading whitespace', ` ${CI_URL}`],
    ['a trailing newline', `${CI_URL}\n`],
    ['a tab inside', CI_URL.replace('ci:ci', 'ci:\tci')],
    ['a query string', `${CI_URL}?sslmode=disable`],
    ['an options= parameter', `${CI_URL}?options=-csearch_path=evil`],
    ['a host= parameter', `${CI_URL}?host=/var/run/postgresql`],
    ['an empty query string', `${CI_URL}?`],
    ['a fragment', `${CI_URL}#ci`],
    ['a percent-encoded database', CI_URL.replace('ci_', '%63i_')],
    ['the postgres: scheme', CI_URL.replace('postgresql:', 'postgres:')],
    ['an upper-case scheme', CI_URL.replace('postgresql:', 'POSTGRESQL:')],
    ['a MySQL URL', CI_URL.replace('postgresql:', 'mysql:')],
    ['localhost', CI_URL.replace('127.0.0.1', 'localhost')],
    ['upper-case LOCALHOST', CI_URL.replace('127.0.0.1', 'LOCALHOST')],
    ['IPv6 loopback', CI_URL.replace('127.0.0.1', '[::1]')],
    ['another loopback address', CI_URL.replace('127.0.0.1', '127.0.0.2')],
    ['0.0.0.0', CI_URL.replace('127.0.0.1', '0.0.0.0')],
    ['a remote IP', CI_URL.replace('127.0.0.1', '10.0.0.5')],
    ['a production-like host', CI_URL.replace('127.0.0.1', 'prod-db.internal')],
    ['the default port 5432', CI_URL.replace('49153', '5432')],
    ['no port', CI_URL.replace(':49153', '')],
    ['an empty port', CI_URL.replace('49153', '')],
    ['a privileged port', CI_URL.replace('49153', '80')],
    ['a port above 65535', CI_URL.replace('49153', '65536')],
    ['a port with a leading zero', CI_URL.replace('49153', '049153')],
    ['another user', CI_URL.replace('ci:ci@', 'postgres:ci@')],
    ['another password', CI_URL.replace('ci:ci@', 'ci:secret@')],
    ['no password', CI_URL.replace('ci:ci@', 'ci@')],
    ['no credentials', CI_URL.replace('ci:ci@', '')],
    ['a second @ in userinfo', CI_URL.replace('ci:ci@', 'ci:ci@evil.example@')],
    ['the fixed database ci', CI_URL.replace(RUN_DATABASE, 'ci')],
    ['another run', CI_URL.replace(RUN_DATABASE, 'ci_1234567890_2')],
    ['another attempt', CI_URL.replace(RUN_DATABASE, 'ci_9876543210_1')],
    ['an upper-case database', CI_URL.replace(RUN_DATABASE, 'CI_9876543210_2')],
    ['a trailing slash', `${CI_URL}/`],
    ['an extra path segment', `${CI_URL}/extra`],
    ['not a URL', 'ci'],
  ])('refuses %s in DATABASE_URL', (_label, url) => {
    expect(() =>
      resolveCiServiceTarget({ ...CI_ENV, DATABASE_URL: url })
    ).toThrow(UnsafeTestDatabaseError);
  });

  it.each([
    'postgresql://ci:hunter2-secret@prod-db.internal:5432/ci_9876543210_2',
    'postgresql://ci:hunter2-secret@127.0.0.1:49153/ci_9876543210_2',
    'postgresql://ci:ci@127.0.0.1:49153/ci_9876543210_2?password=hunter2-secret',
    ' postgresql://ci:hunter2-secret@localhost:5432/prod',
  ])('never puts the URL or the password in the message for %s', (url) => {
    const message = messageOf(() =>
      resolveCiServiceTarget({ ...CI_ENV, DATABASE_URL: url })
    );

    expect(message).toContain('Refusing to use the CI Postgres service');
    expect(message).not.toContain('hunter2-secret');
    expect(message).not.toContain(url.trim());
  });
});

describe('verifyCiDatabase', () => {
  it('accepts a fresh service on a new connection and before migrating', () => {
    expect(verifyCiDatabase(FRESH_SERVICE, TARGET, 'new-connection')).toBe(
      undefined
    );
    expect(verifyCiDatabase(FRESH_SERVICE, TARGET, 'before-migrate')).toBe(
      undefined
    );
  });

  it('accepts the migrated service before test writes', () => {
    expect(
      verifyCiDatabase(MIGRATED_SERVICE, TARGET, 'before-test-writes')
    ).toBe(undefined);
  });

  it('accepts the run database in any order the server lists it', () => {
    const reordered = {
      ...FRESH_SERVICE,
      databases: ['template1', RUN_DATABASE, 'template0', 'postgres'],
    };

    expect(verifyCiDatabase(reordered, TARGET, 'before-migrate')).toBe(
      undefined
    );
  });

  it('refuses when the server returns no identity row', () => {
    expect(() => verifyCiDatabase(undefined, TARGET, 'new-connection')).toThrow(
      UnsafeTestDatabaseError
    );
  });

  it.each(WRONG_IDENTITIES)(
    'refuses %s at every checkpoint',
    (_label, change) => {
      for (const [identity, checkpoint] of [
        [{ ...FRESH_SERVICE, ...change }, 'new-connection'],
        [{ ...FRESH_SERVICE, ...change }, 'before-migrate'],
        [{ ...MIGRATED_SERVICE, ...change }, 'before-test-writes'],
      ] as const) {
        expect(() => verifyCiDatabase(identity, TARGET, checkpoint)).toThrow(
          UnsafeTestDatabaseError
        );
      }
    }
  );

  it.each<[string, Partial<ConnectedDatabaseIdentity>]>([
    ['knex_migrations exists', { has_migrations_table: true }],
    ['users exists', { has_users_table: true }],
  ])('refuses to migrate when %s already', (_label, change) => {
    expect(() =>
      verifyCiDatabase(
        { ...FRESH_SERVICE, ...change },
        TARGET,
        'before-migrate'
      )
    ).toThrow(UnsafeTestDatabaseError);
  });

  it.each<[string, Partial<ConnectedDatabaseIdentity>]>([
    ['knex_migrations is missing', { has_migrations_table: false }],
    ['users is missing', { has_users_table: false }],
  ])('refuses test writes when %s', (_label, change) => {
    expect(() =>
      verifyCiDatabase(
        { ...MIGRATED_SERVICE, ...change },
        TARGET,
        'before-test-writes'
      )
    ).toThrow(UnsafeTestDatabaseError);
  });
});

describe('openVerifiedCiDatabase', () => {
  it.each<[string, Env]>([
    ['DATABASE_URL is missing', { ...CI_ENV, DATABASE_URL: undefined }],
    [
      'the port is 5432',
      { ...CI_ENV, DATABASE_URL: CI_URL.replace('49153', '5432') },
    ],
    ['PGOPTIONS is set', { ...CI_ENV, PGOPTIONS: '-cx=y' }],
    ['GITHUB_RUN_ID is missing', { ...CI_ENV, GITHUB_RUN_ID: undefined }],
    ['RUN_PG_TESTS is missing', { ...CI_ENV, RUN_PG_TESTS: undefined }],
  ])('never opens a connection when %s', async (_label, env) => {
    const events: string[] = [];
    const open = recordingOpen(events, async () => FRESH_SERVICE);

    await expect(
      openVerifiedCiDatabase(env, 'before-migrate', open)
    ).rejects.toThrow(UnsafeTestDatabaseError);
    expect(events).toEqual([]);
  });

  it('opens the resolved URL and checks its identity before returning', async () => {
    const events: string[] = [];
    const open = recordingOpen(events, async () => FRESH_SERVICE);

    await openVerifiedCiDatabase(CI_ENV, 'before-migrate', open);

    expect(events).toEqual([`open ${CI_URL}`, 'identity']);
  });

  it('closes the connection and refuses on a wrong identity', async () => {
    const events: string[] = [];
    const open = recordingOpen(events, async () => ({
      ...FRESH_SERVICE,
      system_identifier: '1',
    }));

    await expect(
      openVerifiedCiDatabase(CI_ENV, 'before-migrate', open)
    ).rejects.toThrow(UnsafeTestDatabaseError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('closes the connection when the identity query fails', async () => {
    const events: string[] = [];
    const queryError = new Error('identity query failed');
    const open = recordingOpen(events, async () => {
      throw queryError;
    });

    await expect(
      openVerifiedCiDatabase(CI_ENV, 'before-migrate', open)
    ).rejects.toBe(queryError);
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
  });

  it('keeps the refusal reason when closing the connection also fails', async () => {
    const events: string[] = [];
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const open = recordingOpen(
      events,
      async () => ({ ...FRESH_SERVICE, in_recovery: true }),
      async () => {
        throw new Error(`close failed for ${CI_URL}`);
      }
    );

    const opening = openVerifiedCiDatabase(CI_ENV, 'before-migrate', open);

    await expect(opening).rejects.toMatchObject({
      name: 'UnsafeTestDatabaseError',
      rule: 'the connected server is a replica',
    });
    expect(events).toEqual([`open ${CI_URL}`, 'identity', 'destroy']);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0][0])).not.toContain(CI_URL);
    errorLog.mockRestore();
  });
});

describe('verifyEachConnection', () => {
  function fakeConnection(
    events: string[],
    query: () => Promise<{ rows: ConnectedDatabaseIdentity[] }>,
    end: () => Promise<void> = async () => undefined
  ): RawCiConnection {
    return {
      query: async (sql) => {
        events.push(sql === CI_IDENTITY_QUERY ? 'identity' : `query ${sql}`);
        return query();
      },
      end: async () => {
        events.push('end');
        return end();
      },
    };
  }

  function runHook(connection: RawCiConnection): Promise<Error | null> {
    return new Promise((resolve) => {
      verifyEachConnection(TARGET)(connection, (error) => resolve(error));
    });
  }

  it('hands back a connection whose first query proves the service', async () => {
    const events: string[] = [];
    const connection = fakeConnection(events, async () => ({
      rows: [MIGRATED_SERVICE],
    }));

    expect(await runHook(connection)).toBe(null);
    expect(events).toEqual(['identity']);
  });

  it.each(WRONG_IDENTITIES)(
    'ends the connection and fails on %s',
    async (_label, change) => {
      const events: string[] = [];
      const connection = fakeConnection(events, async () => ({
        rows: [{ ...FRESH_SERVICE, ...change }],
      }));

      expect(await runHook(connection)).toBeInstanceOf(UnsafeTestDatabaseError);
      expect(events).toEqual(['identity', 'end']);
    }
  );

  it('ends the connection and fails when the identity query fails', async () => {
    const events: string[] = [];
    const queryError = new Error('identity query failed');
    const connection = fakeConnection(events, async () => {
      throw queryError;
    });

    expect(await runHook(connection)).toBe(queryError);
    expect(events).toEqual(['identity', 'end']);
  });

  it('keeps the refusal when ending the connection also fails', async () => {
    const events: string[] = [];
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const connection = fakeConnection(
      events,
      async () => ({ rows: [] }),
      async () => {
        throw new Error('end failed');
      }
    );

    const error = await runHook(connection);

    expect(error).toMatchObject({
      name: 'UnsafeTestDatabaseError',
      rule: 'the server returned no identity row',
    });
    expect(events).toEqual(['identity', 'end']);
    errorLog.mockRestore();
  });
});

describe('requireVerified', () => {
  const connection = { name: 'verified connection' };

  it('returns the connection once it is open and verified', () => {
    expect(requireVerified(connection, true)).toBe(connection);
  });

  it.each<[string, { name: string } | undefined, boolean]>([
    ['no connection was opened', undefined, false],
    ['the flag is set but no connection is open', undefined, true],
    ['the connection is open but was not verified', connection, false],
  ])('refuses when %s', (_label, value, verified) => {
    expect(() => requireVerified(value, verified)).toThrow(
      UnsafeTestDatabaseError
    );
  });
});
