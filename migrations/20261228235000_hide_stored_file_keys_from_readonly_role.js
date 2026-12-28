const { applyReadonlyGrants } = require('./support/readonlyGrants');

// scripts/prod-readonly-grants.sql now hides held_decks.storage_key,
// chat_attachments.s3_key and mindmap_storage_cleanups.object_key, the bucket
// keys of a user's stored file, and mindmaps.data and io_drafts.images, which
// embed image keys. Earlier grants gave all five to the read-only role; this
// takes them back.
// Down does nothing, like 20261228170000: revoking would also take back what
// earlier runs granted.
exports.up = async (knex) => {
  await applyReadonlyGrants(knex);
};

exports.down = async () => {};
