import Knex from 'knex';

import KnexConfig from '../KnexConfig';

const migration = require('../../migrations/20261228004145_grant_readonly_select_on_password_attempts.js');
const everyTableMigration = require('../../migrations/20261228170000_apply_readonly_grants_to_every_table.js');
const capabilityUrlMigration = require('../../migrations/20261228220000_hide_capability_url_columns_from_readonly_role.js');
const deckKeyMigration = require('../../migrations/20261228230000_hide_deck_key_columns_from_readonly_role.js');
const storedFileKeyMigration = require('../../migrations/20261228235000_hide_stored_file_keys_from_readonly_role.js');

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
      ['dropbox_uploads', 'link'],
      ['users', 'signup_origin'],
      ['uploads', 'key'],
      ['deck_shares', 'upload_key'],
      ['held_decks', 'storage_key'],
      ['chat_attachments', 's3_key'],
      ['mindmap_storage_cleanups', 'object_key'],
      ['mindmaps', 'data'],
      ['io_drafts', 'images'],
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
      ['held_decks', 'filename'],
      ['chat_attachments', 'filename'],
      ['abandoned_checkout_recovery_emails', 'recovery_url_expires_at'],
      ['google_drive_uploads', 'url'],
      ['notion_top_level_pages', 'url'],
      ['feature_flags', 'key'],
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

(RUN_INTEGRATION ? describe : describe.skip)(
  '20261228220000 hides capability URL columns against a migrated Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    let createdRole = false;

    async function tablePrivilege(table: string): Promise<boolean> {
      const result = await db.raw(
        'select has_table_privilege(?, ?, ?) as allowed',
        [ROLE, table, 'SELECT']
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

    async function capabilityColumnAccess() {
      return {
        dropboxWholeTable: await tablePrivilege('public.dropbox_uploads'),
        dropboxLink: await columnSelect('public.dropbox_uploads', 'link'),
        dropboxName: await columnSelect('public.dropbox_uploads', 'name'),
        usersSignupOrigin: await columnSelect('public.users', 'signup_origin'),
        usersSignupCountry: await columnSelect(
          'public.users',
          'signup_country'
        ),
      };
    }

    const CAPABILITY_COLUMNS_HIDDEN = {
      dropboxWholeTable: false,
      dropboxLink: false,
      dropboxName: true,
      usersSignupOrigin: false,
      usersSignupCountry: true,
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
      await expect(capabilityUrlMigration.up(db)).resolves.toBeUndefined();
      await expect(capabilityUrlMigration.down(db)).resolves.toBeUndefined();
      expect(await roleExists()).toBe(false);
    });

    it('takes back dropbox_uploads.link and users.signup_origin that the earlier grants exposed', async () => {
      if (!(await roleExists())) {
        await db.raw('create role readonly_checks nologin');
        createdRole = true;
      }
      await db.raw('grant select on public.dropbox_uploads to readonly_checks');
      await db.raw(
        'grant select (id, signup_origin, signup_country) on public.users to readonly_checks'
      );
      expect(await columnSelect('public.dropbox_uploads', 'link')).toBe(true);
      expect(await columnSelect('public.users', 'signup_origin')).toBe(true);

      await capabilityUrlMigration.up(db);

      expect(await capabilityColumnAccess()).toEqual(CAPABILITY_COLUMNS_HIDDEN);
    });

    it('gives the same grants when it runs again, and keeps them on rollback', async () => {
      await capabilityUrlMigration.up(db);
      await capabilityUrlMigration.up(db);
      expect(await capabilityColumnAccess()).toEqual(CAPABILITY_COLUMNS_HIDDEN);

      await capabilityUrlMigration.down(db);
      expect(await capabilityColumnAccess()).toEqual(CAPABILITY_COLUMNS_HIDDEN);
    });
  }
);

(RUN_INTEGRATION ? describe : describe.skip)(
  '20261228230000 hides deck key columns against a migrated Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    let createdRole = false;

    async function tablePrivilege(table: string): Promise<boolean> {
      const result = await db.raw(
        'select has_table_privilege(?, ?, ?) as allowed',
        [ROLE, table, 'SELECT']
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

    async function deckKeyColumnAccess() {
      return {
        uploadsWholeTable: await tablePrivilege('public.uploads'),
        uploadsKey: await columnSelect('public.uploads', 'key'),
        uploadsFilename: await columnSelect('public.uploads', 'filename'),
        uploadsCreatedAt: await columnSelect('public.uploads', 'created_at'),
        deckSharesWholeTable: await tablePrivilege('public.deck_shares'),
        deckSharesUploadKey: await columnSelect(
          'public.deck_shares',
          'upload_key'
        ),
        deckSharesViewCount: await columnSelect(
          'public.deck_shares',
          'view_count'
        ),
        featureFlagsKey: await columnSelect('public.feature_flags', 'key'),
      };
    }

    const DECK_KEY_COLUMNS_HIDDEN = {
      uploadsWholeTable: false,
      uploadsKey: false,
      uploadsFilename: true,
      uploadsCreatedAt: true,
      deckSharesWholeTable: false,
      deckSharesUploadKey: false,
      deckSharesViewCount: true,
      featureFlagsKey: true,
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
      await expect(deckKeyMigration.up(db)).resolves.toBeUndefined();
      await expect(deckKeyMigration.down(db)).resolves.toBeUndefined();
      expect(await roleExists()).toBe(false);
    });

    it('takes back uploads.key and deck_shares.upload_key that the earlier grants exposed', async () => {
      if (!(await roleExists())) {
        await db.raw('create role readonly_checks nologin');
        createdRole = true;
      }
      await db.raw(
        'grant select (id, key, filename, created_at) on public.uploads to readonly_checks'
      );
      await db.raw('grant select on public.deck_shares to readonly_checks');
      expect(await columnSelect('public.uploads', 'key')).toBe(true);
      expect(await columnSelect('public.deck_shares', 'upload_key')).toBe(true);

      await deckKeyMigration.up(db);

      expect(await deckKeyColumnAccess()).toEqual(DECK_KEY_COLUMNS_HIDDEN);
    });

    it('gives the same grants when it runs again, and keeps them on rollback', async () => {
      await deckKeyMigration.up(db);
      await deckKeyMigration.up(db);
      expect(await deckKeyColumnAccess()).toEqual(DECK_KEY_COLUMNS_HIDDEN);

      await deckKeyMigration.down(db);
      expect(await deckKeyColumnAccess()).toEqual(DECK_KEY_COLUMNS_HIDDEN);
    });
  }
);

(RUN_INTEGRATION ? describe : describe.skip)(
  '20261228235000 hides stored file key columns against a migrated Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    let createdRole = false;

    async function tablePrivilege(table: string): Promise<boolean> {
      const result = await db.raw(
        'select has_table_privilege(?, ?, ?) as allowed',
        [ROLE, table, 'SELECT']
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

    async function storedFileKeyColumnAccess() {
      return {
        heldDecksWholeTable: await tablePrivilege('public.held_decks'),
        heldDecksId: await columnSelect('public.held_decks', 'id'),
        heldDecksStorageKey: await columnSelect(
          'public.held_decks',
          'storage_key'
        ),
        heldDecksFilename: await columnSelect('public.held_decks', 'filename'),
        heldDecksCreatedAt: await columnSelect(
          'public.held_decks',
          'created_at'
        ),
        chatAttachmentsWholeTable: await tablePrivilege(
          'public.chat_attachments'
        ),
        chatAttachmentsId: await columnSelect('public.chat_attachments', 'id'),
        chatAttachmentsS3Key: await columnSelect(
          'public.chat_attachments',
          's3_key'
        ),
        chatAttachmentsByteSize: await columnSelect(
          'public.chat_attachments',
          'byte_size'
        ),
        chatAttachmentsContentType: await columnSelect(
          'public.chat_attachments',
          'content_type'
        ),
        mindmapCleanupsWholeTable: await tablePrivilege(
          'public.mindmap_storage_cleanups'
        ),
        mindmapCleanupsId: await columnSelect(
          'public.mindmap_storage_cleanups',
          'id'
        ),
        mindmapCleanupsObjectKey: await columnSelect(
          'public.mindmap_storage_cleanups',
          'object_key'
        ),
        mindmapCleanupsAttempts: await columnSelect(
          'public.mindmap_storage_cleanups',
          'attempts'
        ),
        mindmapsWholeTable: await tablePrivilege('public.mindmaps'),
        mindmapsId: await columnSelect('public.mindmaps', 'id'),
        mindmapsData: await columnSelect('public.mindmaps', 'data'),
        mindmapsTitle: await columnSelect('public.mindmaps', 'title'),
        mindmapsUpdatedAt: await columnSelect('public.mindmaps', 'updated_at'),
        ioDraftsWholeTable: await tablePrivilege('public.io_drafts'),
        ioDraftsId: await columnSelect('public.io_drafts', 'id'),
        ioDraftsImages: await columnSelect('public.io_drafts', 'images'),
        ioDraftsName: await columnSelect('public.io_drafts', 'name'),
        ioDraftsMode: await columnSelect('public.io_drafts', 'mode'),
        ioDraftsUpdatedAt: await columnSelect('public.io_drafts', 'updated_at'),
      };
    }

    const STORED_FILE_KEY_COLUMNS_HIDDEN = {
      heldDecksWholeTable: false,
      heldDecksId: true,
      heldDecksStorageKey: false,
      heldDecksFilename: true,
      heldDecksCreatedAt: true,
      chatAttachmentsWholeTable: false,
      chatAttachmentsId: true,
      chatAttachmentsS3Key: false,
      chatAttachmentsByteSize: true,
      chatAttachmentsContentType: true,
      mindmapCleanupsWholeTable: false,
      mindmapCleanupsId: true,
      mindmapCleanupsObjectKey: false,
      mindmapCleanupsAttempts: true,
      mindmapsWholeTable: false,
      mindmapsId: true,
      mindmapsData: false,
      mindmapsTitle: true,
      mindmapsUpdatedAt: true,
      ioDraftsWholeTable: false,
      ioDraftsId: true,
      ioDraftsImages: false,
      ioDraftsName: true,
      ioDraftsMode: true,
      ioDraftsUpdatedAt: true,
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
      await expect(storedFileKeyMigration.up(db)).resolves.toBeUndefined();
      await expect(storedFileKeyMigration.down(db)).resolves.toBeUndefined();
      expect(await roleExists()).toBe(false);
    });

    it('takes back the stored file keys and mind map data that the earlier grants exposed', async () => {
      if (!(await roleExists())) {
        await db.raw('create role readonly_checks nologin');
        createdRole = true;
      }
      await db.raw(
        'grant select (id, storage_key, filename, created_at) on public.held_decks to readonly_checks'
      );
      await db.raw(
        'grant select on public.chat_attachments to readonly_checks'
      );
      await db.raw(
        'grant select on public.mindmap_storage_cleanups to readonly_checks'
      );
      await db.raw('grant select on public.mindmaps to readonly_checks');
      await db.raw('grant select on public.io_drafts to readonly_checks');
      expect(
        await columnSelect('public.mindmap_storage_cleanups', 'object_key')
      ).toBe(true);
      expect(await columnSelect('public.mindmaps', 'data')).toBe(true);
      expect(await columnSelect('public.io_drafts', 'images')).toBe(true);
      expect(await columnSelect('public.held_decks', 'storage_key')).toBe(true);
      expect(await columnSelect('public.chat_attachments', 's3_key')).toBe(
        true
      );

      await storedFileKeyMigration.up(db);

      expect(await storedFileKeyColumnAccess()).toEqual(
        STORED_FILE_KEY_COLUMNS_HIDDEN
      );
    });

    it('gives the same grants when it runs again, and keeps them on rollback', async () => {
      await storedFileKeyMigration.up(db);
      await storedFileKeyMigration.up(db);
      expect(await storedFileKeyColumnAccess()).toEqual(
        STORED_FILE_KEY_COLUMNS_HIDDEN
      );

      await storedFileKeyMigration.down(db);
      expect(await storedFileKeyColumnAccess()).toEqual(
        STORED_FILE_KEY_COLUMNS_HIDDEN
      );
    });
  }
);
