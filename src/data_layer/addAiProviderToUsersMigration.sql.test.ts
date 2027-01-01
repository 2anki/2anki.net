import { readFile } from 'node:fs/promises';
import knex from 'knex';

const migration = require('../../migrations/20270101120000_add_ai_provider_to_users.js');
const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

const PROVIDER_FLAGS = [
  'ai_provider_openai',
  'ai_provider_gemini',
  'ai_provider_mistral',
];

describe('20270101120000 add ai_provider to users', () => {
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

  const recordingKnex = ({ readonlyRolePresent = false } = {}) =>
    Object.assign(
      (table: string) => {
        const builder = db(table);
        Object.assign(builder, {
          then: (resolve: (rows: unknown[]) => void) => {
            capturedSql.push(builder.toString());
            resolve([]);
          },
        });
        return builder;
      },
      {
        raw: (sql: string) => {
          capturedSql.push(sql);
          if (sql.includes('pg_roles')) {
            return Promise.resolve({
              rows: [{ present: readonlyRolePresent }],
            });
          }
          return Promise.resolve({ rows: [] });
        },
      }
    );

  it('adds a nullable text column with no default, so no row is rewritten', async () => {
    await migration.up(recordingKnex());

    const column = capturedSql.find((sql) => /add column/i.test(sql));
    expect(column).toBe('ALTER TABLE users ADD COLUMN ai_provider text');
  });

  it('reruns the read-only grants last, so prod-sql.sh can read the new column', async () => {
    await migration.up(recordingKnex({ readonlyRolePresent: true }));

    const grantsScript = await readFile(READONLY_GRANTS_SCRIPT, 'utf8');
    expect(capturedSql[capturedSql.length - 1]).toBe(grantsScript);
  });

  it('skips the grants where the read-only role does not exist', async () => {
    await migration.up(recordingKnex({ readonlyRolePresent: false }));

    const grantsScript = await readFile(READONLY_GRANTS_SCRIPT, 'utf8');
    expect(capturedSql).not.toContain(grantsScript);
    expect(capturedSql[capturedSql.length - 1]).toMatch(/pg_roles/);
  });

  it('allows only the four providers, without scanning existing rows', async () => {
    await migration.up(recordingKnex());

    const check = capturedSql.find((sql) => /check/i.test(sql));
    expect(check).toBe(
      "ALTER TABLE users ADD CONSTRAINT users_ai_provider_check CHECK (ai_provider IN ('anthropic', 'openai', 'gemini', 'mistral')) NOT VALID"
    );
  });

  it('sets a lock timeout before it alters users', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it.each(PROVIDER_FLAGS)(
    'seeds %s switched off, leaving an existing row alone',
    async (key) => {
      await migration.up(recordingKnex());

      const seed = capturedSql.find((sql) => sql.includes(`'${key}'`));
      expect(seed).toMatch(/^insert into "feature_flags"/);
      expect(seed).toContain('false');
      expect(seed).toMatch(/on conflict \("key"\) do nothing$/);
    }
  );

  it('removes the three flags and the column on rollback', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql).toEqual([
      `delete from "feature_flags" where "key" in ('ai_provider_openai', 'ai_provider_gemini', 'ai_provider_mistral')`,
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE users DROP COLUMN IF EXISTS ai_provider',
    ]);
  });
});
