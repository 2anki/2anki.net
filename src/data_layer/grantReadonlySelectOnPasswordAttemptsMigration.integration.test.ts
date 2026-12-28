import Knex from 'knex';

import KnexConfig from '../KnexConfig';

const migration = require('../../migrations/20261228004145_grant_readonly_select_on_password_attempts.js');

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const ROLE = 'readonly_checks';
const TABLE = 'public.password_attempts';
const WIDER_PRIVILEGES =
  'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER';

(RUN_INTEGRATION ? describe : describe.skip)(
  '20261228004145 grant against a migrated Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    let createdRole = false;

    async function hasPrivilege(privilege: string): Promise<boolean> {
      const result = await db.raw(
        'select has_table_privilege(?, ?, ?) as allowed',
        [ROLE, TABLE, privilege]
      );
      return result.rows[0].allowed;
    }

    async function roleExists(): Promise<boolean> {
      const result = await db.raw(
        'select count(*)::int as n from pg_catalog.pg_roles where rolname = ?',
        [ROLE]
      );
      return result.rows[0].n === 1;
    }

    afterAll(async () => {
      try {
        if (createdRole) {
          await migration.down(db);
          await db.raw('drop role if exists readonly_checks');
        }
      } finally {
        await db.destroy();
      }
    });

    it('does nothing when the read-only role does not exist', async (context) => {
      if (await roleExists()) {
        context.skip();
      }
      await expect(migration.up(db)).resolves.toBeUndefined();
      await expect(migration.down(db)).resolves.toBeUndefined();
      expect(await roleExists()).toBe(false);
    });

    it('grants SELECT and nothing wider when the role exists, and down revokes it', async () => {
      if (!(await roleExists())) {
        await db.raw('create role readonly_checks nologin');
        createdRole = true;
      }

      await migration.up(db);
      expect(await hasPrivilege('SELECT')).toBe(true);
      expect(await hasPrivilege(WIDER_PRIVILEGES)).toBe(false);

      try {
        await migration.down(db);
        expect(await hasPrivilege('SELECT')).toBe(false);
      } finally {
        if (!createdRole) {
          await migration.up(db);
        }
      }
    });
  }
);
