// Allow a verify run only against a local database, resolved the way the server resolves it.
//
//   tsx --env-file=<env file> env_guard.mjs <checkout .env>
//
// Run with the same --env-file launch gives the server. It then loads the checkout .env with
// dotenv as src/server.ts does, imports the server's own knex from src/data_layer, and reads the
// host pg would connect to. Exit 0 only when that host is localhost, 127.0.0.1, ::1 or a unix
// socket and nothing else in the environment points at production.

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
  return problems;
}

async function resolvedHosts() {
  const dataLayer = await import(pathToFileURL(path.join(repoRoot, 'src/data_layer/index.ts')).href);
  const getDatabase = dataLayer.getDatabase ?? dataLayer.default?.getDatabase;
  const database = getDatabase();
  try {
    const settings = database.client.connectionSettings;
    const { Client } = requireFromRepo('pg');
    const client = new Client(settings);
    const connectionString = typeof settings === 'string' ? settings : settings?.connectionString;
    const parsed = connectionString ? requireFromPg('pg-connection-string').parse(connectionString) : {};
    return [
      ['host', client.host],
      ['hostaddr', settings?.hostaddr ?? parsed.hostaddr],
      ['PGHOSTADDR', process.env.PGHOSTADDR],
    ].filter(([, host]) => host != null && host !== '');
  } finally {
    await database.destroy();
  }
}

async function main() {
  loadCheckoutEnv(process.argv[2]);
  const problems = environmentProblems(process.env);
  if (problems.length === 0) {
    for (const [name, host] of await resolvedHosts()) {
      if (!isLocalHost(host)) problems.push(`database ${name} ${JSON.stringify(host)} is not local; launch runs migrations against it`);
    }
  }
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`[verify-2anki] FAIL: ${problem}\n`);
    process.exit(1);
  }
  process.stdout.write('[verify-2anki] database host is local\n');
}

await main();
