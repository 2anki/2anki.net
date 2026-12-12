// verify-2anki only: preloaded into the server under verify with `--import`, never in production.
// Before pg opens a connection it checks the host, and once connected it asks the database for
// inet_server_addr() before knex gets the connection. A non-local answer ends the process with
// TRIPWIRE_EXIT before any migration runs. Each connection is appended to VERIFY_2ANKI_DB_LOG.

import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectionProblem, hostProblem } from './db_check.mjs';

const TRIPWIRE_EXIT = 70;
const SERVER_ADDR_QUERY = 'select inet_server_addr()::text as addr, inet_server_port() as port';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const pg = createRequire(path.join(repoRoot, 'package.json'))('pg');
const logFile = process.env.VERIFY_2ANKI_DB_LOG;

function record(entry) {
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
}

function trip(problem, host) {
  try {
    record({ event: 'refused', host, problem });
  } finally {
    process.stderr.write(`[verify-2anki] DB TRIPWIRE: ${problem}; stopping before any query\n`);
    process.exit(TRIPWIRE_EXIT);
  }
}

async function confirmLocal(client) {
  const host = client.connectionParameters.host;
  try {
    const result = await client.query(SERVER_ADDR_QUERY);
    const serverAddr = result.rows[0]?.addr ?? null;
    const problem = connectionProblem({ host, serverAddr });
    if (problem) trip(problem, host);
    record({ event: 'connected', host, serverAddr, serverPort: result.rows[0]?.port ?? null });
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

const originalConnect = pg.Client.prototype.connect;
pg.Client.prototype.connect = function connectThroughTripwire(callback) {
  const host = this.connectionParameters.host;
  const refused = hostProblem(host);
  if (refused) trip(refused, host);
  const connected = new Promise((resolve, reject) => {
    originalConnect.call(this, (error) => (error ? reject(error) : resolve()));
  }).then(() => confirmLocal(this));
  if (typeof callback === 'function') {
    connected.then(() => callback(null, this), (error) => callback(error));
    return undefined;
  }
  return connected.then(() => this);
};
