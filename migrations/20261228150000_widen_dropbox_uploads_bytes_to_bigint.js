// A paying pick can be up to the 10,000 MB paying cap, and an integer column
// refused anything over 2 GiB, so those picks failed the insert with a 400
// before the download started. Widening keeps every stored value as it is.
// The type change rewrites the table under an exclusive lock, so a busy
// lock gives up after 5s rather than queue every Dropbox request behind it.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE bigint');
};

// Narrowing fails and rolls back while any row holds a size over 2 GiB; no
// row is clamped or deleted to make it fit.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('ALTER TABLE dropbox_uploads ALTER COLUMN bytes TYPE integer');
};
