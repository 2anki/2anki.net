import knex, { Knex } from 'knex';

const migration = require('../../migrations/20261214130000_create_heard_about_answers.js');

describe('20261214130000 create heard_about_answers DDL shape', () => {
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

  const recordingKnex = () => ({
    fn: db.fn,
    raw: (sql: string) => {
      capturedSql.push(sql);
      return Promise.resolve();
    },
    schema: {
      createTable: (
        table: string,
        builder: (t: Knex.CreateTableBuilder) => void
      ) => {
        for (const statement of db.schema.createTable(table, builder).toSQL()) {
          capturedSql.push(statement.sql);
        }
        return Promise.resolve();
      },
      dropTableIfExists: (table: string) => {
        for (const statement of db.schema.dropTableIfExists(table).toSQL()) {
          capturedSql.push(statement.sql);
        }
        return Promise.resolve();
      },
    },
  });

  it('keys one answer per account and deletes it with the account', async () => {
    await migration.up(recordingKnex());

    const joined = capturedSql.join('\n');
    expect(joined).toContain('create table "heard_about_answers"');
    expect(joined).toMatch(/primary key \("owner"\)/);
    expect(joined).toMatch(
      /foreign key \("owner"\) references "users" \("id"\) on delete CASCADE/
    );
  });

  it('caps the stored choice and free text', async () => {
    await migration.up(recordingKnex());

    const joined = capturedSql.join('\n');
    expect(joined).toContain('"source" varchar(32) null');
    expect(joined).toContain('"detail" varchar(200) null');
  });

  it('bounds the lock it takes on users', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('drops the table on rollback', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql.join('\n')).toContain(
      'drop table if exists "heard_about_answers"'
    );
  });
});
