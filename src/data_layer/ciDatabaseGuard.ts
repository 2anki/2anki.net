const CI_DATABASE_URLS: ReadonlySet<string> = new Set([
  'postgresql://ci:ci@localhost:5432/ci',
  'postgresql://ci:ci@127.0.0.1:5432/ci',
  'postgres://ci:ci@localhost:5432/ci',
  'postgres://ci:ci@127.0.0.1:5432/ci',
]);
const CI_PROTOCOLS: ReadonlySet<string> = new Set(['postgres:', 'postgresql:']);
const CI_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);
const CI_PORT = '5432';
const CI_USER = 'ci';
const CI_PASSWORD = 'ci';
const CI_DATABASE = 'ci';

export const CI_IDENTITY_QUERY =
  'select current_database() as database, pg_is_in_recovery() as in_recovery';

export type GuardEnv = Readonly<Record<string, string | undefined>>;

export interface ConnectedDatabaseIdentity {
  database: string;
  in_recovery: boolean;
}

export interface CiDatabaseHandle {
  readIdentity(): Promise<ConnectedDatabaseIdentity | undefined>;
  destroy(): Promise<void>;
}

export class UnsafeTestDatabaseError extends Error {
  constructor(readonly rule: string) {
    super(`Refusing to run the Postgres integration suite: ${rule}`);
    this.name = 'UnsafeTestDatabaseError';
  }
}

function refuse(rule: string): never {
  throw new UnsafeTestDatabaseError(rule);
}

function parseDatabaseUrl(url: string): URL {
  try {
    return new URL(url);
  } catch {
    return refuse('DATABASE_URL does not parse as a URL');
  }
}

export function assertIsolatedCiDatabase(
  url: string | undefined,
  env: GuardEnv
): string {
  if (env.RUN_PG_TESTS !== 'true') {
    return refuse('RUN_PG_TESTS is not exactly "true"');
  }
  if (env.GITHUB_ACTIONS !== 'true') {
    return refuse('GITHUB_ACTIONS is not exactly "true"');
  }
  if (env.CI !== 'true') {
    return refuse('CI is not exactly "true"');
  }
  if (url == null || url === '') {
    return refuse('DATABASE_URL is missing or empty');
  }
  if (url.trim() !== url) {
    return refuse('DATABASE_URL has surrounding whitespace');
  }
  if (url.toLowerCase() !== url) {
    return refuse('DATABASE_URL contains an upper-case character');
  }
  if (url.includes('%')) {
    return refuse('DATABASE_URL contains percent-encoding');
  }
  if (url.includes('?') || url.includes('#')) {
    return refuse('DATABASE_URL carries a query string or fragment');
  }
  const parsed = parseDatabaseUrl(url);
  if (!CI_PROTOCOLS.has(parsed.protocol)) {
    return refuse('protocol is not postgres: or postgresql:');
  }
  if (!CI_HOSTNAMES.has(parsed.hostname)) {
    return refuse('host is not localhost or 127.0.0.1');
  }
  if (parsed.port !== CI_PORT) {
    return refuse('port is not 5432');
  }
  if (parsed.username !== CI_USER) {
    return refuse('user is not the CI user');
  }
  if (parsed.password !== CI_PASSWORD) {
    return refuse('password is not the CI password');
  }
  if (parsed.pathname !== `/${CI_DATABASE}`) {
    return refuse('database is not exactly ci');
  }
  if (!CI_DATABASE_URLS.has(url)) {
    return refuse('DATABASE_URL is not one of the exact CI database URLs');
  }
  return url;
}

export function assertConnectedToCiDatabase(
  identity: ConnectedDatabaseIdentity | undefined
): void {
  if (identity == null) {
    return refuse('the server returned no identity row');
  }
  if (identity.database !== CI_DATABASE) {
    return refuse('the connected database is not named ci');
  }
  if (identity.in_recovery !== false) {
    return refuse('the connected server is a replica');
  }
}

export async function openVerifiedCiDatabase<T extends CiDatabaseHandle>(
  env: GuardEnv,
  open: (connection: string) => T
): Promise<T> {
  const connection = assertIsolatedCiDatabase(env.DATABASE_URL, env);
  const handle = open(connection);
  try {
    assertConnectedToCiDatabase(await handle.readIdentity());
  } catch (error) {
    await handle.destroy();
    throw error;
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
