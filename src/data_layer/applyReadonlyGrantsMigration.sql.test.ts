import { readFileSync } from 'node:fs';

const everyTableMigration = require('../../migrations/20261228170000_apply_readonly_grants_to_every_table.js');
const capabilityUrlMigration = require('../../migrations/20261228220000_hide_capability_url_columns_from_readonly_role.js');
const deckKeyMigration = require('../../migrations/20261228230000_hide_deck_key_columns_from_readonly_role.js');
const storedFileKeyMigration = require('../../migrations/20261228235000_hide_stored_file_keys_from_readonly_role.js');
const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

const ROLE_CHECK =
  "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') AS present";

describe.each([
  [
    '20261228170000 apply the read-only grants to every table',
    everyTableMigration,
  ],
  ['20261228220000 hide capability URL columns', capabilityUrlMigration],
  ['20261228230000 hide deck key columns', deckKeyMigration],
  ['20261228235000 hide stored file key columns', storedFileKeyMigration],
])('%s', (_name, migration) => {
  let capturedSql: string[];

  const recordingKnex = (roleExists: boolean) => ({
    raw: (sql: string) => {
      capturedSql.push(sql);
      return Promise.resolve({ rows: [{ present: roleExists }] });
    },
  });

  beforeEach(() => {
    capturedSql = [];
  });

  it('reads the grants from scripts/prod-readonly-grants.sql', () => {
    expect(READONLY_GRANTS_SCRIPT).toMatch(
      /[/\\]scripts[/\\]prod-readonly-grants\.sql$/
    );
    expect(readFileSync(READONLY_GRANTS_SCRIPT, 'utf8')).toContain(
      'GRANT SELECT ON public.%I TO readonly_checks'
    );
  });

  it('runs the grant script unchanged when the read-only role exists', async () => {
    await migration.up(recordingKnex(true));

    expect(capturedSql).toEqual([
      ROLE_CHECK,
      readFileSync(READONLY_GRANTS_SCRIPT, 'utf8'),
    ]);
  });

  it('only checks for the role when it does not exist', async () => {
    await migration.up(recordingKnex(false));

    expect(capturedSql).toEqual([ROLE_CHECK]);
  });

  it('leaves the grants in place on rollback', async () => {
    await migration.down(recordingKnex(true));

    expect(capturedSql).toEqual([]);
  });
});
