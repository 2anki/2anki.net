const { applyReadonlyGrants } = require('./support/readonlyGrants');

const TABLE = 'mindmap_storage_cleanups';

// One row per deleted mind map whose stored images are not yet confirmed
// gone. It is written in the same transaction that deletes the map, so images
// are only removed once the map can no longer come back, and a failed removal
// stays here for the daily cleanup to retry. No foreign keys: the map row is
// already gone. Account deletion removes the user's rows in deleteUser, so no
// row names a deleted user; their pending images are then left in storage.
// No column holds a secret or a file capability: images are served only to
// their signed-in owner, so the read-only role may read every column.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable(TABLE, (table) => {
    table.bigIncrements('id').primary();
    table.uuid('mindmap_id').notNullable().unique();
    table.integer('user_id').notNullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('last_attempt_at', { useTz: true }).nullable();
  });
  await applyReadonlyGrants(knex);
};

// Dropping the table forgets which deleted maps still have images in storage;
// those objects are then left behind until a separate sweep removes them.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.dropTableIfExists(TABLE);
};
