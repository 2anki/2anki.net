import { readFileSync } from 'node:fs';

const {
  READONLY_GRANTS_SCRIPT,
} = require('../../migrations/support/readonlyGrants.js');

function hiddenTableColumnsIn(grantScript: string): string[] {
  const tableList =
    /hidden_table_columns\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/.exec(
      grantScript
    );
  if (tableList == null) {
    throw new Error('prod-readonly-grants.sql has no hidden_table_columns');
  }
  return [...tableList[1].matchAll(/'([a-z0-9_]+\.[a-z0-9_]+)'/g)].map(
    (match) => match[1]
  );
}

describe('hidden_table_columns in the read-only grant script', () => {
  const hidden = hiddenTableColumnsIn(
    readFileSync(READONLY_GRANTS_SCRIPT, 'utf8')
  );

  it.each([
    'uploads.key',
    'deck_shares.upload_key',
    'held_decks.storage_key',
    'chat_attachments.s3_key',
    'mindmap_storage_cleanups.object_key',
    'mindmaps.data',
    'io_drafts.images',
    'dropbox_uploads.link',
    'users.signup_origin',
    'uploads.object_id',
    'jobs.object_id',
    'error_events.url',
  ])('hides %s', (column) => {
    expect(hidden).toContain(column);
  });
});
