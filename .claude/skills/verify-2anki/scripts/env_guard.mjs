// Allow a verify run only against a local database, resolved in the server's order.
//
//   tsx --env-file=<env file> env_guard.mjs <checkout .env>
//
// Run with the same --env-file launch gives the server. The server's imports are hoisted above
// its dotenv.config call, so its knex is built from the shell and the --env-file alone; this
// script imports src/data_layer first for the same reason. It then loads the checkout .env with
// dotenv, the way the server does once its imports have run, and passes the knex settings through
// pg's own ConnectionParameters, which fills PG* defaults from the environment when pg connects.
// The DATABASE_URL left after dotenv is resolved the same way, because later readers and the
// conversion child processes inherit it. Exit 0 only when every host reached either way is local.

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../../../..');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const requireFromPg = createRequire(requireFromRepo.resolve('pg'));

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const POSTGRES_SCHEMES = ['postgres://', 'postgresql://'];
const LIVE_SECRET_PREFIXES = [
  ['sk_live_', 'a live Stripe secret key'],
  ['rk_live_', 'a live Stripe restricted key'],
  ['SG.', 'a SendGrid API key'],
];

const isLocalHost = (host) => typeof host === 'string' && (host.startsWith('/') || LOCAL_HOSTS.has(host));

async function serverKnexSettings() {
  const dataLayer = await import(pathToFileURL(path.join(repoRoot, 'src/data_layer/index.ts')).href);
  const getDatabase = dataLayer.getDatabase ?? dataLayer.default?.getDatabase;
  const database = getDatabase();
  const settings = structuredClone(database.client.connectionSettings ?? {});
  await database.destroy();
  return settings;
}

async function knexSettingsFor(connection) {
  const database = requireFromRepo('knex')({ client: 'pg', connection });
  const settings = structuredClone(database.client.connectionSettings ?? {});
  await database.destroy();
  return settings;
}

function loadCheckoutEnv(checkoutEnv) {
  if (checkoutEnv != null && existsSync(checkoutEnv)) {
    requireFromRepo('dotenv').config({ path: checkoutEnv, quiet: true });
  }
}

function environmentProblems(env) {
  const problems = [];
  if ((env.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
    problems.push('NODE_ENV=production; this skill drives local dev only');
  }
  if ((env.INSTANCE_ID ?? '').trim().toLowerCase() === 'singapore') {
    problems.push('INSTANCE_ID=singapore skips the background jobs, so the ready line never prints');
  }
  for (const [key, value] of Object.entries(env)) {
    const secret = LIVE_SECRET_PREFIXES.find(([prefix]) => (value ?? '').trim().startsWith(prefix));
    if (secret != null) problems.push(`${key} holds ${secret[1]}; a verify run uses no live third-party credentials`);
  }
  const url = env.DATABASE_URL;
  if (url != null && url !== '') {
    if (/[\r\n\0]/.test(url)) problems.push('DATABASE_URL contains a line break or NUL');
    if (!POSTGRES_SCHEMES.some((scheme) => url.startsWith(scheme))) {
      problems.push('DATABASE_URL must start with postgres:// or postgresql://');
    }
  }
  if ((env.PGSERVICE ?? '') !== '') {
    problems.push('PGSERVICE is set; a service file can name any host, so the database host is not local');
  }
  return problems;
}

function settingsHosts(label, settings) {
  const ConnectionParameters = requireFromRepo('pg/lib/connection-parameters');
  const parameters = new ConnectionParameters(settings);
  const connectionString = typeof settings === 'string' ? settings : settings?.connectionString;
  const parsed = connectionString ? requireFromPg('pg-connection-string').parse(connectionString) : {};
  return [
    [`${label} host`, parameters.host],
    [`${label} hostaddr`, settings?.hostaddr ?? parsed.hostaddr],
  ];
}

async function reachableHosts(serverSettings, env) {
  const fromEnv = (key) => (env[key] ?? '').split(',').map((host) => [key, host.trim()]);
  const inherited = env.DATABASE_URL ? settingsHosts('inherited DATABASE_URL', await knexSettingsFor(env.DATABASE_URL)) : [];
  return [
    ...settingsHosts('server knex', serverSettings),
    ...inherited,
    ...fromEnv('PGHOST'),
    ...fromEnv('PGHOSTADDR'),
  ].filter(([, host]) => host != null && host !== '');
}

async function main() {
  const settings = await serverKnexSettings();
  loadCheckoutEnv(process.argv[2]);
  const problems = environmentProblems(process.env);
  if (problems.length > 0) return report(problems);
  try {
    for (const [name, host] of await reachableHosts(settings, process.env)) {
      if (!isLocalHost(host)) problems.push(`database ${name} ${JSON.stringify(host)} is not local; launch runs migrations against it`);
    }
  } catch (error) {
    problems.push(`the database host could not be resolved (${error.message}), so it is not known to be local`);
  }
  return report(problems);
}

function report(problems) {
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`[verify-2anki] FAIL: ${problem}\n`);
    process.exit(1);
  }
  process.stdout.write('[verify-2anki] database host is local\n');
}

await main();
