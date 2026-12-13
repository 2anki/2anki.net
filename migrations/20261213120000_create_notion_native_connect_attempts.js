const TABLE = 'notion_native_connect_attempts';

// One row per Connect Notion started inside the iOS or Mac app. It ties the
// OAuth state to the account and to a challenge only that app install can
// answer, and holds the Notion grant (encrypted, like notion_tokens.token)
// between the callback and the app's authenticated completion. Rows live for
// minutes. The foreign key takes a brief lock on users, hence the timeout.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable(TABLE, (table) => {
    table.increments('id').primary();
    table
      .integer('owner')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    table.string('state_hash', 64).notNullable().unique();
    table.string('challenge', 43).notNullable();
    table.timestamp('state_used_at', { useTz: true }).nullable();
    table.string('handoff_hash', 64).nullable().unique();
    table.text('pending_grant').nullable();
    table.integer('failed_completions').notNullable().defaultTo(0);
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.index(['owner']);
    table.index(['expires_at']);
  });
};

// Dropping the table abandons any connect in flight; the user starts again.
// No saved Notion connection lives here.
exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
