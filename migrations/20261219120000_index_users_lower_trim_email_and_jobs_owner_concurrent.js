exports.config = { transaction: false };

// The payer-address proof, Stripe customer matching and email lookups filter
// users on lower(trim(email)), which the unique index on raw email cannot
// serve, and the jobs list, job limit and job delete filter on owner, which is
// the second column of the only jobs index. CONCURRENTLY so neither build
// write-locks users or jobs during a deploy.
exports.up = async (knex) => {
  await knex.schema.raw(
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS users_lower_trim_email_idx ON users (lower(trim(email)))'
  );
  await knex.schema.raw(
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_owner_idx ON jobs (owner)'
  );
};

exports.down = async (knex) => {
  await knex.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS jobs_owner_idx');
  await knex.schema.raw(
    'DROP INDEX CONCURRENTLY IF EXISTS users_lower_trim_email_idx'
  );
};
