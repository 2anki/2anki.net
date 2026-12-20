import {
  type ConnectedDatabaseIdentity,
  assertConnectedToCiDatabase,
  assertIsolatedCiDatabase,
  UnsafeTestDatabaseError,
} from './ciDatabaseGuard';

const CI_URL = 'postgresql://ci:ci@localhost:5432/ci';
const CI_ENV = { RUN_PG_TESTS: 'true', GITHUB_ACTIONS: 'true', CI: 'true' };

describe('assertIsolatedCiDatabase', () => {
  it.each([
    'postgresql://ci:ci@localhost:5432/ci',
    'postgresql://ci:ci@127.0.0.1:5432/ci',
    'postgres://ci:ci@localhost:5432/ci',
    'postgres://ci:ci@127.0.0.1:5432/ci',
  ])('accepts %s inside the CI job', (url) => {
    expect(assertIsolatedCiDatabase(url, CI_ENV)).toBe(url);
  });

  it.each<[string, string | undefined]>([
    ['a missing URL', undefined],
    ['an empty URL', ''],
    ['a MySQL URL', 'mysql://ci:ci@localhost:5432/ci'],
    ['an HTTP URL', 'http://ci:ci@localhost:5432/ci'],
    ['a remote IP', 'postgresql://ci:ci@10.0.0.5:5432/ci'],
    ['a production-like host', 'postgresql://ci:ci@prod-db.internal:5432/ci'],
    ['IPv6 loopback', 'postgresql://ci:ci@[::1]:5432/ci'],
    ['another port', 'postgresql://ci:ci@localhost:5433/ci'],
    ['no port', 'postgresql://ci:ci@localhost/ci'],
    ['another user', 'postgresql://postgres:ci@localhost:5432/ci'],
    ['another password', 'postgresql://ci:secret@localhost:5432/ci'],
    ['no password', 'postgresql://ci@localhost:5432/ci'],
    ['a database called ci2', 'postgresql://ci:ci@localhost:5432/ci2'],
    ['a database called Ci', 'postgresql://ci:ci@localhost:5432/Ci'],
    ['the postgres database', 'postgresql://ci:ci@localhost:5432/postgres'],
    ['an extra path segment', 'postgresql://ci:ci@localhost:5432/ci/extra'],
    ['a trailing slash', 'postgresql://ci:ci@localhost:5432/ci/'],
    [
      'a host= parameter',
      'postgresql://ci:ci@localhost:5432/ci?host=/var/run/postgresql',
    ],
    [
      'an options= parameter',
      'postgresql://ci:ci@localhost:5432/ci?options=-csearch_path=evil',
    ],
    [
      'an sslmode parameter',
      'postgresql://ci:ci@localhost:5432/ci?sslmode=disable',
    ],
    ['an empty query string', 'postgresql://ci:ci@localhost:5432/ci?'],
    ['a fragment', 'postgresql://ci:ci@localhost:5432/ci#ci'],
    ['a percent-encoded host', 'postgresql://ci:ci@%6cocalhost:5432/ci'],
    ['a percent-encoded database', 'postgresql://ci:ci@localhost:5432/%63i'],
    ['leading whitespace', ' postgresql://ci:ci@localhost:5432/ci'],
    ['a trailing newline', 'postgresql://ci:ci@localhost:5432/ci\n'],
    ['an upper-case scheme', 'POSTGRESQL://ci:ci@localhost:5432/ci'],
    ['an upper-case host', 'postgresql://ci:ci@LOCALHOST:5432/ci'],
    [
      'a second @ in userinfo',
      'postgresql://ci:ci@evil.example@localhost:5432/ci',
    ],
    ['not a URL', 'ci'],
  ])('refuses %s', (_label, url) => {
    expect(() => assertIsolatedCiDatabase(url, CI_ENV)).toThrow(
      UnsafeTestDatabaseError
    );
  });

  it.each<[string, Record<string, string | undefined>]>([
    ['RUN_PG_TESTS is missing', { ...CI_ENV, RUN_PG_TESTS: undefined }],
    ['RUN_PG_TESTS is TRUE', { ...CI_ENV, RUN_PG_TESTS: 'TRUE' }],
    ['RUN_PG_TESTS is 1', { ...CI_ENV, RUN_PG_TESTS: '1' }],
    ['GITHUB_ACTIONS is missing', { ...CI_ENV, GITHUB_ACTIONS: undefined }],
    ['CI is missing', { ...CI_ENV, CI: undefined }],
  ])('refuses the CI URL when %s', (_label, env) => {
    expect(() => assertIsolatedCiDatabase(CI_URL, env)).toThrow(
      UnsafeTestDatabaseError
    );
  });

  it('never puts the password or the URL in the error message', () => {
    const url = 'postgresql://ci:hunter2-secret@prod-db.internal:5432/ci';

    let message = '';
    try {
      assertIsolatedCiDatabase(url, CI_ENV);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('Refusing to run the Postgres integration suite');
    expect(message).not.toContain('hunter2-secret');
    expect(message).not.toContain(url);
  });
});

describe('assertConnectedToCiDatabase', () => {
  it('accepts the primary database named ci', () => {
    const identity = { database: 'ci', in_recovery: false };

    expect(assertConnectedToCiDatabase(identity)).toBeUndefined();
  });

  it.each<[string, ConnectedDatabaseIdentity | undefined]>([
    ['no identity row', undefined],
    ['a database called ci2', { database: 'ci2', in_recovery: false }],
    ['a database called Ci', { database: 'Ci', in_recovery: false }],
    ['a replica', { database: 'ci', in_recovery: true }],
  ])('refuses %s', (_label, identity) => {
    expect(() => assertConnectedToCiDatabase(identity)).toThrow(
      UnsafeTestDatabaseError
    );
  });
});
