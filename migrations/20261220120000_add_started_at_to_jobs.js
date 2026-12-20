exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '3s'");
  await knex.schema.alterTable('jobs', (table) => {
    table.timestamp('started_at', { useTz: true });
  });
};

// Lossy: dropping the column loses the start time of every run recorded since
// the deploy. After a revert the ops job duration percentiles go back to
// created_at, which a restarted or re-synced job row carries from its first run.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '3s'");
  await knex.schema.alterTable('jobs', (table) => {
    table.dropColumn('started_at');
  });
};
