const TABLE = 'password_attempts';

// One row per password attempt that got past the account-wide cap, keyed by
// a keyed hash of the account (never the address itself). Rows live for the
// cap's window and are pruned as new ones arrive. Shared by both deploy colors
// and kept across restarts, unlike the in-memory per-network throttle.
exports.up = async (knex) => {
  await knex.schema.createTable(TABLE, (table) => {
    table.bigIncrements('id').primary();
    table.string('subject_hash', 64).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.index(['subject_hash', 'created_at']);
    table.index(['created_at']);
  });
};

// Dropping the table forgets the attempts of the last 15 minutes; the cap
// starts counting again from zero. No user data lives here.
exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
