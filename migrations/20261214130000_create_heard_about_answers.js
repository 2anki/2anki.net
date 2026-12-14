const TABLE = 'heard_about_answers';

// One row per account that was asked where it heard about 2anki, written the
// first time it answers or closes the question; that first write is final.
// source is null when the question was closed without an answer. detail is the
// optional free text, which can name people, so it stays out of analytics.
// The foreign key takes a brief lock on users, hence the timeout.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable(TABLE, (table) => {
    table
      .integer('owner')
      .primary()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    table.string('source', 32).nullable();
    table.string('detail', 200).nullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
  });
};

// Dropping the table loses every answer collected so far; export it first
// once it has run in production.
exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
