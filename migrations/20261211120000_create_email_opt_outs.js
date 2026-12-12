const TABLE = 'email_opt_outs';

exports.up = async (knex) => {
  await knex.schema.createTable(TABLE, (table) => {
    table.text('email_hash').primary();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
