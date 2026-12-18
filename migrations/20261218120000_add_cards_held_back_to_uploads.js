exports.up = async (knex) => {
  await knex.schema.alterTable('uploads', (table) => {
    table.integer('cards_held_back');
  });
};

exports.down = async (knex) =>
  knex.schema.alterTable('uploads', (table) => {
    table.dropColumn('cards_held_back');
  });
