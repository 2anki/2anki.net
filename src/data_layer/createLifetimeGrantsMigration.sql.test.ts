import knex, { Knex } from 'knex';

const migration = require('../../migrations/20261228120000_create_lifetime_grants.js');

describe('20261228120000 create lifetime_grants DDL shape', () => {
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

  it.each(['up', 'down'] as const)(
    'sets a lock timeout before it touches the schema on %s',
    async (direction) => {
      await migration[direction](recordingKnex());

      expect(capturedSql[0]).toBe("SET LOCAL lock_timeout = '5s'");
      expect(capturedSql.length).toBeGreaterThan(1);
    }
  );

  it('keeps one grant per payment source and account, deleted with the account', async () => {
    await migration.up(recordingKnex());

    const joined = capturedSql.join('\n');
    expect(joined).toContain('create table "lifetime_grants"');
    expect(joined).toMatch(
      /unique \("payment_intent_id", "user_id"\)|\("payment_intent_id", "user_id"\)/
    );
    expect(joined).toMatch(
      /foreign key \("user_id"\) references "users" \("id"\) on delete CASCADE/
    );
  });
});
