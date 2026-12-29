exports.up = async (knex) => {
  await knex.schema.alterTable('emoji_feedback', (t) => {
    t.string('file_format', 16).nullable();
    t.string('outcome', 16).nullable();
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('emoji_feedback', (t) => {
    t.dropColumn('file_format');
    t.dropColumn('outcome');
  });
};
