const TABLE = 'mindmap_storage_cleanups';

const GRANT_IF_ROLE_EXISTS = `DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') THEN
    GRANT SELECT ON public.mindmap_storage_cleanups TO readonly_checks;
  END IF;
END
$grant$`;

// One row per deleted mind map whose stored images are not yet confirmed
// gone. It is written in the same transaction that deletes the map, so images
// are only removed once the map can no longer come back, and a failed removal
// stays here for the daily cleanup to retry. No foreign keys: the map row is
// already gone, and an account deletion must not drop the pending work.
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
  await knex.raw(GRANT_IF_ROLE_EXISTS);
};

// Dropping the table forgets which deleted maps still have images in storage;
// those objects are then left behind until a separate sweep removes them.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.dropTableIfExists(TABLE);
};
