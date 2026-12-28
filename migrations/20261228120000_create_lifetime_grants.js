const TABLE = 'lifetime_grants';

// One row per account a Stripe lifetime payment unlocked, written in the
// same transaction that sets users.patreon. held_before records that the
// account already had lifetime (a legacy Patreon link or a manual grant), so
// a refund of this payment only ends access the payment was the sole source
// of. reversed_at is set once a full refund or lost dispute ended it.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable(TABLE, (table) => {
    table.bigIncrements('id').primary();
    table
      .integer('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
    table.text('payment_intent_id').notNullable();
    table.boolean('held_before').notNullable();
    table
      .timestamp('granted_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('reversed_at', { useTz: true }).nullable();
    table.unique(['payment_intent_id', 'user_id']);
    table.index(['user_id']);
  });
};

// Dropping the table forgets which accounts a Stripe payment unlocked; every
// later lifetime refund then goes to manual review. users.patreon is untouched.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.dropTableIfExists(TABLE);
};
