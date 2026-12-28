exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable('account_deletion_codes', (t) => {
    t.increments('id').primary();
    t.integer('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    t.string('code_hash', 255).notNullable();
    t.timestamp('expires_at').notNullable();
    t.timestamp('used_at').nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id', 'created_at']);
  });
};

// Rolling back discards live codes; each is single use and lasts 10 minutes,
// so users ask again. It also deletes this migration's knex_migrations row, so
// the legacy app exemption reads null and closes (fails safe) once each server
// process restarts: a running process keeps the start time it already read.
// Running the migration again moves the legacy cutoff to the time of the re-run.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.dropTableIfExists('account_deletion_codes');
};
