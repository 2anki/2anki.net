// Accounts whose address is on a throwaway mail service get the signed-out
// card terms and no AI credits gift (#5568). A constant default is a catalog
// change on Postgres 11 and later, so the column is added without a rewrite.
exports.up = async (knex) => {
  await knex.schema.alterTable('users', (table) => {
    table.boolean('disposable_email').notNullable().defaultTo(false);
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('disposable_email');
  });
};
