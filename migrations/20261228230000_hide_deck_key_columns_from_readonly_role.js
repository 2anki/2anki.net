const { applyReadonlyGrants } = require('./support/readonlyGrants');

// scripts/prod-readonly-grants.sql now hides uploads.key and its copy
// deck_shares.upload_key, the storage name of a deck, which carries the deck's
// object id. 20261228170000 granted both to the read-only role; this takes
// them back. Down does nothing, like 20261228170000: revoking would also take
// back what earlier runs granted.
exports.up = async (knex) => {
  await applyReadonlyGrants(knex);
};

exports.down = async () => {};
