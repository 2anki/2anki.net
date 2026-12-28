import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { MIGRATIONS_DIRECTORY } from './ciMigrationOrder';

const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

const FIRST_MIGRATION_WITH_THE_HELPER =
  '20261228170000_apply_readonly_grants_to_every_table.js';

// An applied migration is never edited. When the grant script starts hiding a
// column an applied migration added, a later migration applies the grants for
// it, and this maps the applied one to that later one.
const GRANTS_APPLIED_LATER_BY = new Map([
  [
    '20261228233000_add_object_key_to_mindmap_storage_cleanups.js',
    '20261228235000_hide_stored_file_keys_from_readonly_role.js',
  ],
]);

const CREATES_A_TABLE =
  /\bcreateTable(?:IfNotExists|Like)?\s*\(|\bcreate\s+(?:(?:unlogged|temp|temporary)\s+)?table\b/i;
const CALLS_THE_HELPER = /\bapplyReadonlyGrants\s*\(/;
const COMMENTS = /\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm;

function withoutComments(source: string): string {
  return source.replace(
    COMMENTS,
    (_comment, before: string | undefined) => before ?? ''
  );
}

type MigrationSource = { name: string; source: string };
type HiddenColumns = { names: string[]; suffix: RegExp };

function hiddenColumnsFrom(grantScript: string): HiddenColumns {
  const list = /hidden_columns\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/.exec(
    grantScript
  );
  const tableList =
    /hidden_table_columns\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/.exec(
      grantScript
    );
  const suffix = /hidden_suffix\s+text\s*:=\s*'([^']+)'/.exec(grantScript);
  if (list == null || tableList == null || suffix == null) {
    throw new Error(
      'prod-readonly-grants.sql has no hidden_columns, hidden_table_columns or hidden_suffix'
    );
  }
  return {
    names: [
      ...[...list[1].matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]),
      ...[...tableList[1].matchAll(/'[a-z0-9_]+\.([a-z0-9_]+)'/g)].map(
        (match) => match[1]
      ),
    ],
    suffix: new RegExp(suffix[1]),
  };
}

const RAW_SQL_COLUMN_NAMES = [
  /\badd\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([a-z0-9_]+)/gi,
  /\brename\s+(?:column\s+)?[a-z0-9_]+\s+to\s+([a-z0-9_]+)/gi,
];

function columnNamesIn(source: string): string[] {
  const quotedNames = [...source.matchAll(/['"`]([a-z0-9_]+)['"`]/g)].map(
    (match) => match[1]
  );
  const rawSqlNames = RAW_SQL_COLUMN_NAMES.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1].toLowerCase())
  );
  return [...quotedNames, ...rawSqlNames];
}

function namesAHiddenColumn(
  source: string,
  hiddenColumns: HiddenColumns
): boolean {
  return columnNamesIn(source).some(
    (name) =>
      hiddenColumns.names.includes(name) || hiddenColumns.suffix.test(name)
  );
}

function migrationsMissingReadonlyGrants(
  migrations: MigrationSource[],
  hiddenColumns: HiddenColumns
): string[] {
  return migrations
    .filter(({ name }) => name > FIRST_MIGRATION_WITH_THE_HELPER)
    .filter(
      ({ source }) =>
        CREATES_A_TABLE.test(source) ||
        namesAHiddenColumn(source, hiddenColumns)
    )
    .filter(({ source }) => !CALLS_THE_HELPER.test(withoutComments(source)))
    .map(({ name }) => name);
}

const HIDDEN_COLUMNS = hiddenColumnsFrom(
  readFileSync(READONLY_GRANTS_SCRIPT, 'utf8')
);

describe('migrations after 20261228170000 keep the read-only grants current', () => {
  it('keeps every ? out of the grant script, since knex rewrites it to a binding', () => {
    expect(readFileSync(READONLY_GRANTS_SCRIPT, 'utf8')).not.toContain('?');
  });

  it('reads the hidden column list from the grant script', () => {
    expect(HIDDEN_COLUMNS.names).toEqual(
      expect.arrayContaining([
        'password',
        'token_hash',
        'payment_intent_id',
        'pending_grant',
        'state_hash',
        'handoff_hash',
        'challenge',
        'recovery_url',
        'anon_id',
        'anonymous_id',
        'payload',
        'object_id',
      ])
    );
  });

  it.each(['webhook_secret', 'invite_token', 'nonce_hash'])(
    'reads a suffix from the grant script that hides %s',
    (column) => {
      expect(HIDDEN_COLUMNS.suffix.test(column)).toBe(true);
    }
  );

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
    [
      'a column with a hidden suffix added to an existing table',
      "exports.up = (knex) => knex.schema.alterTable('users', (t) => { t.text('webhook_secret'); });",
    ],
    [
      'a raw ADD COLUMN with an unquoted hidden suffix',
      "exports.up = (knex) => knex.raw('ALTER TABLE users ADD COLUMN invite_token text');",
    ],
    [
      'a raw ADD COLUMN IF NOT EXISTS with an unquoted hidden name',
      "exports.up = (knex) => knex.raw('alter table held_decks add column if not exists anon_id text');",
    ],
    [
      'a raw RENAME COLUMN to an unquoted hidden name',
      "exports.up = (knex) => knex.raw('ALTER TABLE users RENAME COLUMN nickname TO api_token');",
    ],
    [
      'a hidden suffix column whose name has a digit',
      "exports.up = (knex) => knex.schema.alterTable('users', (t) => { t.text('s3_token'); });",
    ],
    [
      'a raw CREATE UNLOGGED TABLE',
      "exports.up = (knex) => knex.raw('CREATE UNLOGGED TABLE public.t (id int)');",
    ],
    [
      'a table-creating migration that names the helper only in a comment',
      "// await applyReadonlyGrants(knex);\nexports.up = (knex) => knex.schema.createTable('t', () => {});",
    ],
    [
      'a table-creating migration that names the helper only in a block comment',
      "/* applyReadonlyGrants(knex) */\nexports.up = (knex) => knex.schema.createTable('t', () => {});",
    ],
    [
      'a column a table-qualified entry hides',
      "exports.up = (knex) => knex.schema.alterTable('subscriptions', (t) => { t.jsonb('payload'); });",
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
    for (const [applied, later] of GRANTS_APPLIED_LATER_BY) {
      const laterMigration = migrations.find(({ name }) => name === later);
      expect(later > applied).toBe(true);
      expect(
        CALLS_THE_HELPER.test(withoutComments(laterMigration?.source ?? ''))
      ).toBe(true);
    }
    expect(
      migrationsMissingReadonlyGrants(migrations, HIDDEN_COLUMNS).filter(
        (name) => !GRANTS_APPLIED_LATER_BY.has(name)
      ),
      'Check each new column against hidden_columns in scripts/prod-readonly-grants.sql, add any secret it misses, then call applyReadonlyGrants(knex) from migrations/support/readonlyGrants.js last in up'
    ).toEqual([]);
  });
});
