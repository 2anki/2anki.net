// A token family is every access and refresh token issued from one
// authorization code, carried through each rotation, so a replayed refresh
// token revokes its own family rather than every connection the user holds on
// that client. Nullable with no default, so the column is a metadata-only
// change; rows issued before it keep a null family and are revoked by user and
// client as before. Revocation filters on user_id first, which the existing
// user_id indexes serve, so no new index.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '3s'");
  await knex.schema.alterTable('mcp_access_tokens', (table) => {
    table.uuid('family_id');
  });
  await knex.schema.alterTable('mcp_refresh_tokens', (table) => {
    table.uuid('family_id');
  });
};

// Lossy: dropping the columns forgets which tokens share a family. After a
// revert every replayed refresh token revokes by user and client again, which
// is the behaviour before this migration.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '3s'");
  await knex.schema.alterTable('mcp_refresh_tokens', (table) => {
    table.dropColumn('family_id');
  });
  await knex.schema.alterTable('mcp_access_tokens', (table) => {
    table.dropColumn('family_id');
  });
};
