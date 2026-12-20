import knex, { Knex } from 'knex';

export const OWNER = '7';

export async function createJobCompletionDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('jobs', (t) => {
    t.increments('id');
    t.string('owner').notNullable();
    t.string('object_id').notNullable();
    t.string('title');
    t.string('type');
    t.string('status');
    t.timestamp('created_at').defaultTo(database.fn.now());
    t.timestamp('last_edited_time');
    t.timestamp('started_at');
    t.text('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  await database.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.text('email');
    t.integer('cards_used_this_month').notNullable().defaultTo(0);
    t.timestamp('cards_month_started_at').nullable();
    t.boolean('disposable_email').notNullable().defaultTo(false);
  });
  await database('users').insert({
    id: Number(OWNER),
    email: 'learner@example.invalid',
    cards_used_this_month: 0,
  });
  return database;
}

export async function insertJob(
  database: Knex,
  objectId: string,
  status: string
): Promise<void> {
  await database('jobs').insert({
    owner: OWNER,
    object_id: objectId,
    status,
    title: 'Deck',
    type: 'page',
    last_edited_time: new Date(),
  });
}

export async function jobStatus(
  database: Knex,
  objectId: string
): Promise<string | undefined> {
  const row = await database('jobs')
    .where({ object_id: objectId, owner: OWNER })
    .first('status');
  return row?.status;
}

export async function cardsUsed(database: Knex): Promise<number> {
  const row = await database('users')
    .where({ id: Number(OWNER) })
    .first('cards_used_this_month');
  return Number(row?.cards_used_this_month);
}

export async function failCardUsageWrites(database: Knex): Promise<void> {
  await database.raw(
    "create trigger refuse_card_usage before update of cards_used_this_month on users begin select raise(abort, 'card usage write refused'); end"
  );
}
