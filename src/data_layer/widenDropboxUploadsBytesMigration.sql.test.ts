const migration = require('../../migrations/20261228150000_widen_dropbox_uploads_bytes_to_bigint.js');

describe('20261228150000 widen dropbox_uploads.bytes DDL shape', () => {
  let capturedSql: string[];

  const recordingKnex = () => ({
    raw: (sql: string, bindings?: unknown[]) => {
      if (bindings !== undefined) {
        throw new Error('the migration takes no bindings');
      }
      capturedSql.push(sql);
      return Promise.resolve();
    },
  });

  beforeEach(() => {
    capturedSql = [];
  });

  it('widens the column in one statement so NOT NULL is kept, not dropped and re-checked', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE bigint',
    ]);
  });

  it('narrows back to integer on rollback without a cast that would clamp or drop a row', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE integer',
    ]);
  });
});
