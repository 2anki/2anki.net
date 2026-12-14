import knex, { Knex } from 'knex';

const migration = require('../../migrations/20261214120000_drop_re_engagement_feedback.js');

describe('20261214120000 drop re_engagement_feedback DDL shape', () => {
  let db: ReturnType<typeof knex>;
  let capturedSql: string[];

  beforeAll(() => {
    db = knex({ client: 'pg' });
  });

  afterAll(async () => {
    await db.destroy();
  });

  beforeEach(() => {
    capturedSql = [];
  });

  const capture = (compiled: { sql: string }[]) => {
    for (const statement of compiled) {
      capturedSql.push(statement.sql);
    }
    return Promise.resolve();
  };

  const recordingKnex = () => ({
    fn: db.fn,
    raw: (sql: string) => {
      capturedSql.push(sql);
      return Promise.resolve();
    },
    schema: {
      dropTableIfExists: (table: string) =>
        capture(db.schema.dropTableIfExists(table).toSQL()),
      createTable: (
        table: string,
        builder: (t: Knex.CreateTableBuilder) => void
      ) => capture(db.schema.createTable(table, builder).toSQL()),
    },
  });

  it('drops the table only if it still exists', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'drop table if exists "re_engagement_feedback"',
    ]);
  });

  it('recreates the original columns on rollback', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect(capturedSql[1]).toBe(
      'create table "re_engagement_feedback" ("id" serial primary key, "email_id" integer not null, "stopped_reason" varchar(64) not null, "content_type" varchar(64) not null, "comment" text null, "created_at" timestamptz not null default CURRENT_TIMESTAMP)'
    );
  });

  it('restores the cascading email foreign key and its index on rollback', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql.slice(2)).toEqual([
      'alter table "re_engagement_feedback" add constraint "re_engagement_feedback_email_id_foreign" foreign key ("email_id") references "re_engagement_emails" ("id") on delete CASCADE',
      'create index "re_engagement_feedback_email_id_index" on "re_engagement_feedback" ("email_id")',
    ]);
  });
});
