import knex, { Knex } from 'knex';

const ACCOUNT_SEND_LOGS = [
  're_engagement_emails',
  'inactivity_emails',
  'price_lock_in_emails',
];

export async function createUnsubscribeDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable().unique();
    t.boolean('email_verified').notNullable().defaultTo(false);
    t.text('language').nullable();
  });
  for (const table of ACCOUNT_SEND_LOGS) {
    await database.schema.createTable(table, (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('token').unique();
    });
  }
  await database.schema.createTable('pass_winback_notifications', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.string('campaign').notNullable();
    t.string('token').notNullable();
  });
  await database.schema.createTable(
    'abandoned_checkout_recovery_emails',
    (t) => {
      t.text('session_id').primary();
      t.text('user_email').notNullable();
      t.string('token', 128).nullable().unique();
      t.text('recovery_url').nullable();
      t.timestamp('recovery_url_expires_at').nullable();
    }
  );
  await database.schema.createTable('email_preferences', (t) => {
    t.integer('user_id').primary();
    t.boolean('marketing_opt_out').notNullable().defaultTo(false);
    t.timestamp('updated_at').notNullable().defaultTo(database.fn.now());
  });
  await database.schema.createTable('email_opt_outs', (t) => {
    t.text('email_hash').primary();
    t.timestamp('created_at').notNullable().defaultTo(database.fn.now());
  });
  return database;
}
