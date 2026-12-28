const { applyReadonlyGrants } = require('./support/readonlyGrants');

// scripts/prod-readonly-grants.sql now hides dropbox_uploads.link, a Dropbox
// shared link that opens the user's file, and users.signup_origin, which holds
// the share token or password reset token of a signup that landed on /s/<token>
// or /users/r/<token> before those were stored as the bare prefix. 20261228170000
// granted both to the read-only role; this takes them back. Down does nothing,
// like 20261228170000: revoking would also take back what earlier runs granted.
exports.up = async (knex) => {
  await applyReadonlyGrants(knex);
};

exports.down = async () => {};
