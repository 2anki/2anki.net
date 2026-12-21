/*
 * The Postgres integration suite writes rows and runs every migration, so it
 * may only ever reach the throwaway postgres:14 service container of the
 * test-pg job in .github/workflows/server.yml. Every check below fails
 * closed, and no message ever carries the URL or the password.
 *
 * Before any connection (resolveCiServiceTarget, pure):
 *   RUN_PG_TESTS, GITHUB_ACTIONS and CI are exactly "true" (necessary, never
 *   proof: they are plain env vars); no env var starts with PG, so libpq-style
 *   PGOPTIONS, PGSSLMODE, PGAPPNAME and friends cannot change the session;
 *   GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT are plain decimal numbers;
 *   CI_PG_SYSTEM_IDENTIFIER, which the workflow read from inside the service
 *   container (docker exec on job.services.postgres.id), is a decimal number;
 *   DATABASE_URL is exactly
 *   postgresql://ci:ci@127.0.0.1:<port>/ci_<run id>_<run attempt>, with the
 *   port in 1024-65535 and never the default 5432 (the service publishes a
 *   random host port), the host literally 127.0.0.1 (localhost can resolve to
 *   ::1), and no query, fragment, percent-encoding or whitespace.
 *
 * On every new physical connection, before knex runs anything else on it
 * (pool afterCreate; knex's own `select version()` is skipped because the
 * version is pinned), and again explicitly at open:
 *   system_identifier equals CI_PG_SYSTEM_IDENTIFIER, which binds the TCP
 *   endpoint to the cluster inside the service container; the database is
 *   ci_<run id>_<run attempt>; current_user is ci; server_version_num is 14xxxx;
 *   the server is not in recovery; the postmaster started under
 *   CI_SERVICE_MAX_AGE_SECONDS ago (the job timeout); the cluster holds exactly
 *   postgres, template0, template1 and the run database, and exactly one
 *   non-pg_ role, ci.
 *
 * Once at open, by phase, before the first migration or the first test write:
 *   before-migrate: neither public.knex_migrations nor public.users exists;
 *   before-test-writes: both exist, so the migrate step ran on this cluster.
 */

const CI_FLAGS = ['RUN_PG_TESTS', 'GITHUB_ACTIONS', 'CI'] as const;
const CI_SERVICE_ROLE = 'ci';
const CI_SERVICE_CREDENTIALS = 'ci:ci';
const CI_SERVICE_HOST = '127.0.0.1';
const DEFAULT_POSTGRES_PORT = 5432;
const LOWEST_SERVICE_PORT = 1024;
const HIGHEST_PORT = 65535;
const CLUSTER_DATABASES = ['postgres', 'template0', 'template1'];
const RUN_ID_PATTERN = /^[1-9]\d{0,19}$/;
const RUN_ATTEMPT_PATTERN = /^[1-9]\d{0,2}$/;
const SYSTEM_IDENTIFIER_PATTERN = /^-?[1-9]\d{0,18}$/;
const SERVER_VERSION_PATTERN = /^14\d{4}$/;
const URL_SHAPE = /^postgresql:\/\/([^@/]*)@([^/]*)\/([^/]*)$/;
const SERVICE_HOST_AND_PORT = /^127\.0\.0\.1:([1-9]\d{0,4})$/;

export const CI_SERVICE_MAX_AGE_SECONDS = 15 * 60;
export const CI_KNEX_SERVER_VERSION = '14';

export const CI_IDENTITY_QUERY = `select
  current_database() as database,
  current_user as user_name,
  current_setting('server_version_num') as server_version_num,
  pg_is_in_recovery() as in_recovery,
  (select system_identifier::text from pg_control_system()) as system_identifier,
  floor(extract(epoch from now() - pg_postmaster_start_time()))::integer as uptime_seconds,
  to_regclass('public.knex_migrations') is not null as has_migrations_table,
  to_regclass('public.users') is not null as has_users_table,
  array(select datname::text from pg_database order by 1) as databases,
  array(select rolname::text from pg_roles where rolname !~ '^pg_' order by 1) as roles`;

export type GuardEnv = Readonly<Record<string, string | undefined>>;

export type CiCheckpoint =
  | 'new-connection'
  | 'before-migrate'
  | 'before-test-writes';

export type CiOpenPhase = Exclude<CiCheckpoint, 'new-connection'>;

export interface CiServiceTarget {
  connection: string;
  database: string;
  systemIdentifier: string;
}

export interface ConnectedDatabaseIdentity {
  database: string;
  user_name: string;
  server_version_num: string;
  in_recovery: boolean;
  system_identifier: string;
  uptime_seconds: number;
  has_migrations_table: boolean;
  has_users_table: boolean;
  databases: string[];
  roles: string[];
}

export interface CiDatabaseHandle {
  readIdentity(): Promise<ConnectedDatabaseIdentity | undefined>;
  destroy(): Promise<void>;
}

export interface RawCiConnection {
  query(sql: string): Promise<{ rows: ConnectedDatabaseIdentity[] }>;
  end(): Promise<void>;
}

export class UnsafeTestDatabaseError extends Error {
  constructor(readonly rule: string) {
    super(`Refusing to use the CI Postgres service: ${rule}`);
    this.name = 'UnsafeTestDatabaseError';
  }
}

function refuse(rule: string): never {
  throw new UnsafeTestDatabaseError(rule);
}

function assertCiFlags(env: GuardEnv): void {
  for (const flag of CI_FLAGS) {
    if (env[flag] !== 'true') {
      refuse(`${flag} is not exactly "true"`);
    }
  }
}

function assertNoLibpqEnvironment(env: GuardEnv): void {
  if (Object.keys(env).some((key) => key.startsWith('PG'))) {
    refuse('a PG* environment variable is set');
  }
}

function runDatabaseName(env: GuardEnv): string {
  const runId = env.GITHUB_RUN_ID;
  const runAttempt = env.GITHUB_RUN_ATTEMPT;
  if (runId == null || !RUN_ID_PATTERN.test(runId)) {
    return refuse('GITHUB_RUN_ID is missing or not a run id');
  }
  if (runAttempt == null || !RUN_ATTEMPT_PATTERN.test(runAttempt)) {
    return refuse('GITHUB_RUN_ATTEMPT is missing or not a run attempt');
  }
  return `ci_${runId}_${runAttempt}`;
}

function expectedSystemIdentifier(env: GuardEnv): string {
  const identifier = env.CI_PG_SYSTEM_IDENTIFIER;
  if (identifier == null || !SYSTEM_IDENTIFIER_PATTERN.test(identifier)) {
    return refuse('CI_PG_SYSTEM_IDENTIFIER is missing or not a number');
  }
  return identifier;
}

function servicePort(hostAndPort: string): number {
  if (hostAndPort.startsWith('localhost')) {
    return refuse('host is localhost, which can resolve to ::1');
  }
  const match = SERVICE_HOST_AND_PORT.exec(hostAndPort);
  if (match == null) {
    return refuse(`host is not ${CI_SERVICE_HOST} with an explicit port`);
  }
  const port = Number(match[1]);
  if (port === DEFAULT_POSTGRES_PORT) {
    return refuse('port is the default 5432, not the mapped service port');
  }
  if (port < LOWEST_SERVICE_PORT || port > HIGHEST_PORT) {
    return refuse('port is outside 1024-65535');
  }
  return port;
}

function assertServiceUrl(url: string | undefined, database: string): string {
  if (url == null || url === '') {
    return refuse('DATABASE_URL is missing or empty');
  }
  if (/\s/.test(url)) {
    return refuse('DATABASE_URL contains whitespace');
  }
  if (url.includes('?') || url.includes('#')) {
    return refuse('DATABASE_URL carries a query string or fragment');
  }
  if (url.includes('%')) {
    return refuse('DATABASE_URL contains percent-encoding');
  }
  const shape = URL_SHAPE.exec(url);
  if (shape == null) {
    return refuse(
      'DATABASE_URL is not postgresql://user:password@host:port/database'
    );
  }
  const [, credentials, hostAndPort, path] = shape;
  if (credentials !== CI_SERVICE_CREDENTIALS) {
    return refuse('credentials are not the CI service role');
  }
  const port = servicePort(hostAndPort);
  if (path !== database) {
    return refuse('database is not the one named for this run');
  }
  const canonical = `postgresql://${CI_SERVICE_CREDENTIALS}@${CI_SERVICE_HOST}:${port}/${database}`;
  if (url !== canonical) {
    return refuse('DATABASE_URL is not in its canonical form');
  }
  return url;
}

export function resolveCiServiceTarget(env: GuardEnv): CiServiceTarget {
  assertCiFlags(env);
  assertNoLibpqEnvironment(env);
  const database = runDatabaseName(env);
  const systemIdentifier = expectedSystemIdentifier(env);
  const connection = assertServiceUrl(env.DATABASE_URL, database);
  return { connection, database, systemIdentifier };
}

function sameSet(actual: unknown, expected: string[]): boolean {
  if (!Array.isArray(actual) || actual.length !== expected.length) {
    return false;
  }
  const sortedActual = [...actual].sort();
  return [...expected].sort().every((name, i) => sortedActual[i] === name);
}

function assertServiceIdentity(
  identity: ConnectedDatabaseIdentity,
  target: CiServiceTarget
): void {
  if (identity.system_identifier !== target.systemIdentifier) {
    refuse('system_identifier is not the service container cluster');
  }
  if (identity.database !== target.database) {
    refuse('the connected database is not the one named for this run');
  }
  if (identity.user_name !== CI_SERVICE_ROLE) {
    refuse('the connected role is not ci');
  }
  if (!SERVER_VERSION_PATTERN.test(String(identity.server_version_num))) {
    refuse('the server is not PostgreSQL 14');
  }
  if (identity.in_recovery !== false) {
    refuse('the connected server is a replica');
  }
  const uptime = identity.uptime_seconds;
  if (
    !Number.isInteger(uptime) ||
    uptime < 0 ||
    uptime > CI_SERVICE_MAX_AGE_SECONDS
  ) {
    refuse('the server did not start within this job');
  }
  if (!sameSet(identity.databases, [...CLUSTER_DATABASES, target.database])) {
    refuse('the cluster holds other databases than a fresh service');
  }
  if (!sameSet(identity.roles, [CI_SERVICE_ROLE])) {
    refuse('the cluster holds other roles than a fresh service');
  }
}

function assertSchemaState(
  identity: ConnectedDatabaseIdentity,
  checkpoint: CiCheckpoint
): void {
  if (checkpoint === 'before-migrate') {
    if (identity.has_migrations_table !== false) {
      refuse('knex_migrations already exists before migrating');
    }
    if (identity.has_users_table !== false) {
      refuse('users already exists before migrating');
    }
  }
  if (checkpoint === 'before-test-writes') {
    if (identity.has_migrations_table !== true) {
      refuse('knex_migrations is missing, so this cluster was not migrated');
    }
    if (identity.has_users_table !== true) {
      refuse('users is missing, so this cluster was not migrated');
    }
  }
}

export function verifyCiDatabase(
  identity: ConnectedDatabaseIdentity | undefined,
  target: CiServiceTarget,
  checkpoint: CiCheckpoint
): void {
  if (identity == null) {
    return refuse('the server returned no identity row');
  }
  assertServiceIdentity(identity, target);
  assertSchemaState(identity, checkpoint);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

async function closeAfterFailure(
  close: () => Promise<void>,
  failure: unknown
): Promise<never> {
  try {
    await close();
  } catch (closeError) {
    console.error(
      `[ci-db] closing the connection after a failure also failed (${errorName(closeError)}); rethrowing the original failure`
    );
  }
  throw failure;
}

export async function failAfterClosing(
  handle: Pick<CiDatabaseHandle, 'destroy'>,
  failure: unknown
): Promise<never> {
  return closeAfterFailure(() => handle.destroy(), failure);
}

export function verifyEachConnection(target: CiServiceTarget) {
  return (
    connection: RawCiConnection,
    done: (error: Error | null, connection?: RawCiConnection) => void
  ): void => {
    connection
      .query(CI_IDENTITY_QUERY)
      .then((result) =>
        verifyCiDatabase(result.rows[0], target, 'new-connection')
      )
      .then(
        () => done(null, connection),
        (failure: unknown) =>
          closeAfterFailure(() => connection.end(), failure).catch(
            (error: Error) => done(error)
          )
      );
  };
}

export async function openVerifiedCiDatabase<T extends CiDatabaseHandle>(
  env: GuardEnv,
  phase: CiOpenPhase,
  open: (target: CiServiceTarget) => T
): Promise<T> {
  const target = resolveCiServiceTarget(env);
  const handle = open(target);
  try {
    verifyCiDatabase(await handle.readIdentity(), target, phase);
  } catch (failure) {
    return failAfterClosing(handle, failure);
  }
  return handle;
}

export function requireVerified<T>(value: T | undefined, verified: boolean): T {
  if (value == null) {
    return refuse('no verified connection is open');
  }
  if (!verified) {
    return refuse('the connected database was not verified');
  }
  return value;
}
