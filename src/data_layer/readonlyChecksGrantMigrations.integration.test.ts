import Knex from 'knex';

import KnexConfig from '../KnexConfig';

const migration = require('../../migrations/20261228004145_grant_readonly_select_on_password_attempts.js');
const everyTableMigration = require('../../migrations/20261228170000_apply_readonly_grants_to_every_table.js');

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

(RUN_INTEGRATION ? describe : describe.skip)(
  '20261228170000 grants against a migrated Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    let createdRole = false;
    const LIFETIME_GRANTS_VISIBLE = [
      'id',
      'user_id',
      'held_before',
      'granted_at',
      'reversed_at',
    ];

    async function tablePrivilege(
      table: string,
      privilege: string
    ): Promise<boolean> {
      const result = await db.raw(
        'select has_table_privilege(?, ?, ?) as allowed',
        [ROLE, table, privilege]
      );
      return result.rows[0].allowed;
    }

    async function columnSelect(
      table: string,
      column: string
    ): Promise<boolean> {
      const result = await db.raw(
        'select has_column_privilege(?, ?, ?, ?) as allowed',
        [ROLE, table, column, 'SELECT']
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

    async function lifetimeGrantsAccess() {
      return {
        wholeTable: await tablePrivilege('public.lifetime_grants', 'SELECT'),
        visible: await Promise.all(
          LIFETIME_GRANTS_VISIBLE.map((column) =>
            columnSelect('public.lifetime_grants', column)
          )
        ),
        paymentIntentId: await columnSelect(
          'public.lifetime_grants',
          'payment_intent_id'
        ),
        wider: await tablePrivilege('public.lifetime_grants', WIDER_PRIVILEGES),
      };
    }

    const HIDDEN_PAYMENT_ID_ONLY = {
      wholeTable: false,
      visible: LIFETIME_GRANTS_VISIBLE.map(() => true),
      paymentIntentId: false,
      wider: false,
    };

    afterAll(async () => {
      try {
        if (createdRole) {
          await db.raw('drop owned by readonly_checks');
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
      await expect(everyTableMigration.up(db)).resolves.toBeUndefined();
      await expect(everyTableMigration.down(db)).resolves.toBeUndefined();
      expect(await roleExists()).toBe(false);
    });

    it('lets the role read lifetime_grants except its payment intent id', async () => {
      if (!(await roleExists())) {
        await db.raw('create role readonly_checks nologin');
        createdRole = true;
      }

      await everyTableMigration.up(db);

      expect(await lifetimeGrantsAccess()).toEqual(HIDDEN_PAYMENT_ID_ONLY);
    });

    it('hides credential columns and grants whole tables that have none', async () => {
      await everyTableMigration.up(db);

      expect({
        usersId: await columnSelect('public.users', 'id'),
        usersPassword: await columnSelect('public.users', 'password'),
        passwordAttempts: await tablePrivilege(
          'public.password_attempts',
          'SELECT'
        ),
      }).toEqual({
        usersId: true,
        usersPassword: false,
        passwordAttempts: true,
      });
    });

    it.each([
      ['notion_native_connect_attempts', 'pending_grant'],
      ['notion_native_connect_attempts', 'state_hash'],
      ['notion_native_connect_attempts', 'handoff_hash'],
      ['notion_native_connect_attempts', 'challenge'],
      ['mcp_access_tokens', 'token_hash'],
      ['mcp_refresh_tokens', 'token_hash'],
      ['mcp_authorization_codes', 'code_hash'],
      ['api_keys', 'key_hash'],
      ['oauth_identities', 'refresh_token'],
      ['abandoned_checkout_recovery_emails', 'recovery_url'],
      ['subscriptions', 'payload'],
      ['subscriptions_developer', 'payload'],
      ['held_decks', 'anon_id'],
      ['events', 'anonymous_id'],
      ['feature_interest', 'anonymous_id'],
      ['uploads', 'object_id'],
      ['jobs', 'object_id'],
      ['error_events', 'url'],
    ])('refuses the role %s.%s', async (table, column) => {
      await everyTableMigration.up(db);

      expect(await columnSelect(`public.${table}`, column)).toBe(false);
    });

    it.each([
      ['blocks', 'payload'],
      ['settings', 'payload'],
      ['templates', 'payload'],
      ['ankify_sync_logs', 'payload'],
      ['settings', 'object_id'],
      ['held_decks', 'storage_key'],
      ['abandoned_checkout_recovery_emails', 'recovery_url_expires_at'],
      ['google_drive_uploads', 'url'],
      ['notion_top_level_pages', 'url'],
    ])(
      'still lets the role read %s.%s, which no table-qualified entry names',
      async (table, column) => {
        await everyTableMigration.up(db);

        expect(await columnSelect(`public.${table}`, column)).toBe(true);
      }
    );

    it('takes back a hidden column that an earlier whole-table grant exposed', async () => {
      const probe = 'public.readonly_grants_table_grant_probe';
      await db.raw('create table ?? (id int, invite_token text)', [probe]);

      try {
        await db.raw('grant select on ?? to readonly_checks', [probe]);
        await db.raw('grant select on public.held_decks to readonly_checks');
        expect(await columnSelect(probe, 'invite_token')).toBe(true);

        await everyTableMigration.up(db);

        expect({
          probeWholeTable: await tablePrivilege(probe, 'SELECT'),
          probeId: await columnSelect(probe, 'id'),
          probeInviteToken: await columnSelect(probe, 'invite_token'),
          heldDecksWholeTable: await tablePrivilege(
            'public.held_decks',
            'SELECT'
          ),
          heldDecksAnonId: await columnSelect('public.held_decks', 'anon_id'),
        }).toEqual({
          probeWholeTable: false,
          probeId: true,
          probeInviteToken: false,
          heldDecksWholeTable: false,
          heldDecksAnonId: false,
        });
      } finally {
        await db.raw('drop table ??', [probe]);
      }
    });

    it('still lets the role read the rest of notion_native_connect_attempts', async () => {
      await everyTableMigration.up(db);

      expect(
        await Promise.all(
          ['id', 'owner', 'state_used_at', 'expires_at'].map((column) =>
            columnSelect('public.notion_native_connect_attempts', column)
          )
        )
      ).toEqual([true, true, true, true]);
    });

    it('hides a new _hash, _token or _secret column that no list names', async () => {
      const probe = 'public.readonly_grants_pattern_probe';
      await db.raw(
        'create table ?? (id int, label text, webhook_secret text, invite_token text, nonce_hash text, email_hash text)',
        [probe]
      );

      try {
        await everyTableMigration.up(db);

        expect({
          wholeTable: await tablePrivilege(probe, 'SELECT'),
          id: await columnSelect(probe, 'id'),
          label: await columnSelect(probe, 'label'),
          webhookSecret: await columnSelect(probe, 'webhook_secret'),
          inviteToken: await columnSelect(probe, 'invite_token'),
          nonceHash: await columnSelect(probe, 'nonce_hash'),
          emailHash: await columnSelect(probe, 'email_hash'),
        }).toEqual({
          wholeTable: false,
          id: true,
          label: true,
          webhookSecret: false,
          inviteToken: false,
          nonceHash: false,
          emailHash: true,
        });
      } finally {
        await db.raw('drop table ??', [probe]);
      }
    });

    it('gives the same grants when it runs again, and keeps them on rollback', async () => {
      await everyTableMigration.up(db);
      await everyTableMigration.up(db);
      expect(await lifetimeGrantsAccess()).toEqual(HIDDEN_PAYMENT_ID_ONLY);

      await everyTableMigration.down(db);
      expect(await lifetimeGrantsAccess()).toEqual(HIDDEN_PAYMENT_ID_ONLY);
    });
  }
);
