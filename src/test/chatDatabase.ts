import knex, { type Knex } from 'knex';

interface SqliteConnection {
  pragma(statement: string): unknown;
}

export async function createChatDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: {
      afterCreate: (
        connection: SqliteConnection,
        done: (error: Error | null, connection: SqliteConnection) => void
      ) => {
        connection.pragma('foreign_keys = ON');
        done(null, connection);
      },
    },
  });
  await database.schema.createTable('conversations', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.text('title').notNullable();
    t.text('draft_content').nullable();
    t.text('template_slug').nullable();
    t.timestamp('created_at').notNullable().defaultTo(database.fn.now());
    t.timestamp('updated_at').notNullable().defaultTo(database.fn.now());
    t.timestamp('deleted_at').nullable();
  });
  await database.schema.createTable('chat_messages', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.integer('conversation_id')
      .nullable()
      .references('id')
      .inTable('conversations')
      .onDelete('CASCADE');
    t.string('role', 16).notNullable();
    t.text('content').notNullable();
    t.text('attachment_text').nullable();
    t.boolean('had_binary_attachments').notNullable().defaultTo(false);
    t.timestamp('created_at').notNullable().defaultTo(database.fn.now());
  });
  await database.schema.createTable('chat_attachments', (t) => {
    t.increments('id').primary();
    t.integer('message_id')
      .notNullable()
      .references('id')
      .inTable('chat_messages')
      .onDelete('CASCADE');
    t.integer('user_id').notNullable();
    t.text('s3_key').notNullable();
    t.text('filename').notNullable();
    t.text('content_type').notNullable();
    t.integer('byte_size').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(database.fn.now());
  });
  return database;
}
