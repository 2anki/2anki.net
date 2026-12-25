import type { Knex } from 'knex';

export async function createPasswordAttemptsTable(db: Knex): Promise<void> {
  await db.schema.createTable('password_attempts', (t) => {
    t.bigIncrements('id');
    t.string('subject_hash', 64).notNullable();
    t.timestamp('created_at').notNullable();
    t.index(['subject_hash', 'created_at']);
    t.index(['created_at']);
  });
}
