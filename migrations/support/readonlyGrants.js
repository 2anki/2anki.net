const { readFile } = require('node:fs/promises');
const path = require('node:path');

const READONLY_GRANTS_SCRIPT = path.join(
  __dirname,
  '..',
  '..',
  'scripts',
  'prod-readonly-grants.sql'
);

const READONLY_ROLE_EXISTS =
  "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') AS present";

// Runs scripts/prod-readonly-grants.sql, the one definition of what the
// read-only role behind scripts/prod-sql.sh may read, so a migration that
// creates a table leaves it readable with the credential and payment id
// columns hidden. Dev and CI databases have no readonly_checks role; there it
// does nothing. A migration that creates a table calls it last in up, after
// checking that no new column holds a secret the script's list does not name.
async function applyReadonlyGrants(knex) {
  const result = await knex.raw(READONLY_ROLE_EXISTS);
  if (result.rows[0].present !== true) {
    return;
  }
  await knex.raw(await readFile(READONLY_GRANTS_SCRIPT, 'utf8'));
}

module.exports = { applyReadonlyGrants, READONLY_GRANTS_SCRIPT };
