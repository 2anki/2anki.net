import { readFile } from 'node:fs/promises';

const migration = require('../../migrations/20270102120000_add_chat_consent_provider_to_users.js');
const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

describe('20270102120000 add chat_consent_provider to users', () => {
  let capturedSql: string[];

  beforeEach(() => {
    capturedSql = [];
  });

  const recordingKnex = ({ readonlyRolePresent = false } = {}) => ({
    raw: (sql: string) => {
      capturedSql.push(sql);
      if (sql.includes('pg_roles')) {
        return Promise.resolve({ rows: [{ present: readonlyRolePresent }] });
      }
      return Promise.resolve({ rows: [] });
    },
  });

  it('sets a lock timeout before it alters users', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds a nullable text column with no default, so no row is rewritten and every existing consent reads as Anthropic', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql[1]).toBe(
      'ALTER TABLE users ADD COLUMN chat_consent_provider text'
    );
  });

  it('allows only the four providers, without scanning existing rows', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql[2]).toBe(
      "ALTER TABLE users ADD CONSTRAINT users_chat_consent_provider_check CHECK (chat_consent_provider IN ('anthropic', 'openai', 'gemini', 'mistral')) NOT VALID"
    );
  });

  it('reruns the read-only grants last, so prod-sql.sh can read the new column', async () => {
    await migration.up(recordingKnex({ readonlyRolePresent: true }));

    const grantsScript = await readFile(READONLY_GRANTS_SCRIPT, 'utf8');
    expect(capturedSql[capturedSql.length - 1]).toBe(grantsScript);
  });

  it('drops the column on rollback', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE users DROP COLUMN IF EXISTS chat_consent_provider',
    ]);
  });
});
