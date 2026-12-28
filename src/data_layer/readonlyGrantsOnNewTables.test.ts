import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { MIGRATIONS_DIRECTORY } from './ciMigrationOrder';

const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

const FIRST_MIGRATION_WITH_THE_HELPER =
  '20261228160000_apply_readonly_grants_to_every_table.js';

const CREATES_A_TABLE =
  /\bcreateTable(?:IfNotExists|Like)?\s*\(|\bcreate\s+table\b/i;
const CALLS_THE_HELPER = /\bapplyReadonlyGrants\s*\(/;

type MigrationSource = { name: string; source: string };

function hiddenColumnsFrom(grantScript: string): string[] {
  const list = /hidden_columns\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/.exec(
    grantScript
  );
  if (list == null) {
    throw new Error('prod-readonly-grants.sql has no hidden_columns list');
  }
  return [...list[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
}

function namesAHiddenColumn(source: string, hiddenColumns: string[]): boolean {
  return hiddenColumns.some((column) =>
    new RegExp(`['"\`]${column}['"\`]`).test(source)
  );
}

function migrationsMissingReadonlyGrants(
  migrations: MigrationSource[],
  hiddenColumns: string[]
): string[] {
  return migrations
    .filter(({ name }) => name > FIRST_MIGRATION_WITH_THE_HELPER)
    .filter(
      ({ source }) =>
        CREATES_A_TABLE.test(source) ||
        namesAHiddenColumn(source, hiddenColumns)
    )
    .filter(({ source }) => !CALLS_THE_HELPER.test(source))
    .map(({ name }) => name);
}

const HIDDEN_COLUMNS = hiddenColumnsFrom(
  readFileSync(READONLY_GRANTS_SCRIPT, 'utf8')
);

describe('migrations after 20261228160000 keep the read-only grants current', () => {
  it('reads the hidden column list from the grant script', () => {
    expect(HIDDEN_COLUMNS).toEqual(
      expect.arrayContaining(['password', 'token_hash', 'payment_intent_id'])
    );
  });

  it.each([
    [
      'a knex createTable',
      "exports.up = (knex) => knex.schema.createTable('t', (table) => {});",
    ],
    [
      'createTableIfNotExists',
      "exports.up = (knex) => knex.schema.createTableIfNotExists('t', () => {});",
    ],
    [
      'a raw CREATE TABLE',
      "exports.up = (knex) => knex.raw('CREATE TABLE public.t (id int)');",
    ],
    [
      'a hidden column added to an existing table',
      "exports.up = (knex) => knex.schema.alterTable('users', (t) => { t.text('token_hash'); });",
    ],
  ])('flags %s that does not call applyReadonlyGrants', (_label, source) => {
    expect(
      migrationsMissingReadonlyGrants(
        [{ name: '20270101000000_example.js', source }],
        HIDDEN_COLUMNS
      )
    ).toEqual(['20270101000000_example.js']);
  });

  it('accepts a table-creating migration that calls applyReadonlyGrants', () => {
    const source = [
      "const { applyReadonlyGrants } = require('./support/readonlyGrants');",
      'exports.up = async (knex) => {',
      "  await knex.schema.createTable('t', (table) => {});",
      '  await applyReadonlyGrants(knex);',
      '};',
    ].join('\n');

    expect(
      migrationsMissingReadonlyGrants(
        [{ name: '20270101000000_example.js', source }],
        HIDDEN_COLUMNS
      )
    ).toEqual([]);
  });

  it('leaves migrations that touch neither a table nor a hidden column alone', () => {
    expect(
      migrationsMissingReadonlyGrants(
        [
          {
            name: '20270101000000_example.js',
            source:
              "exports.up = (knex) => knex.schema.alterTable('users', (t) => { t.text('nickname'); });",
          },
        ],
        HIDDEN_COLUMNS
      )
    ).toEqual([]);
  });

  it('does not reach back before the migration that introduced the helper', () => {
    expect(
      migrationsMissingReadonlyGrants(
        [
          {
            name: '20261228120000_create_lifetime_grants.js',
            source:
              "exports.up = (knex) => knex.schema.createTable('t', () => {});",
          },
        ],
        HIDDEN_COLUMNS
      )
    ).toEqual([]);
  });

  it('finds every later migration that creates a table or a hidden column calling applyReadonlyGrants', () => {
    const migrations = readdirSync(MIGRATIONS_DIRECTORY)
      .filter((name) => name.endsWith('.js'))
      .map((name) => ({
        name,
        source: readFileSync(path.join(MIGRATIONS_DIRECTORY, name), 'utf8'),
      }));

    expect(migrations.map(({ name }) => name)).toContain(
      FIRST_MIGRATION_WITH_THE_HELPER
    );
    expect(
      migrationsMissingReadonlyGrants(migrations, HIDDEN_COLUMNS),
      'Check each new column against hidden_columns in scripts/prod-readonly-grants.sql, add any secret it misses, then call applyReadonlyGrants(knex) from migrations/support/readonlyGrants.js last in up'
    ).toEqual([]);
  });
});
