const TABLE = 're_engagement_feedback';

// The onboarding survey that wrote here never had a page, and its write and
// read code is gone (#5595). The drop deletes any stored answers for good;
// down() recreates the empty table as the GDPR FK sweep left it, so that
// migration's own down() still finds its foreign key and index. Dropping the
// foreign key briefly locks re_engagement_emails, hence the timeout.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.dropTableIfExists(TABLE);
};

exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable(TABLE, (table) => {
    table.increments('id').primary();
    table
      .integer('email_id')
      .notNullable()
      .references('id')
      .inTable('re_engagement_emails')
      .onDelete('CASCADE');
    table.string('stopped_reason', 64).notNullable();
    table.string('content_type', 64).notNullable();
    table.text('comment').nullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.index(['email_id']);
  });
};
