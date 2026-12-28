const widenBytesMigration = require('../../migrations/20261228150000_widen_dropbox_uploads_bytes_to_bigint.js');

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

  it('widens bytes to bigint in a single ALTER COLUMN TYPE after a 5s lock timeout', async () => {
    await widenBytesMigration.up(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE bigint',
    ]);
  });

  it('narrows bytes back to integer in a single ALTER COLUMN TYPE with no USING clause', async () => {
    await widenBytesMigration.down(recordingKnex());

    expect(capturedSql).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE integer',
    ]);
  });
});
