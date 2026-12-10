// Accounts whose address is on a throwaway mail service get at most 21 cards
// per conversion within the free 100 a month, and no AI credits gift (#5568). A
// constant default is a catalog change on Postgres 11 and later, so the column
// is added without a rewrite.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.alterTable('users', (table) => {
    table.boolean('disposable_email').notNullable().defaultTo(false);
  });
};

// Reverting drops every account's throwaway flag with the column. Running up
// again and then scripts/disposable-email/run-backfill.ts --write restores the
// flags, though the mail-host signal may answer differently by then.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('disposable_email');
  });
};
