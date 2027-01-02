const { applyReadonlyGrants } = require('./support/readonlyGrants');

// The AI provider a chat consent was given for, so a consent for one provider
// does not count for another. NULL means Anthropic: every consent recorded
// before this column existed named Anthropic, so there is no backfill, and a
// nullable column with no default is a catalog change only. The CHECK is added
// NOT VALID: every row is NULL, so there is nothing to validate, and new writes
// are still checked.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('ALTER TABLE users ADD COLUMN chat_consent_provider text');
  await knex.raw(
    "ALTER TABLE users ADD CONSTRAINT users_chat_consent_provider_check CHECK (chat_consent_provider IN ('anthropic', 'openai', 'gemini', 'mistral')) NOT VALID"
  );
  // users has column-level grants for the read-only role, which do not cover a
  // column added later; chat_consent_provider holds no secret, so it is granted.
  await applyReadonlyGrants(knex);
};

// Reverting forgets which provider each consent covered; with the code
// reverted too, any recorded consent counts for every provider again.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw(
    'ALTER TABLE users DROP COLUMN IF EXISTS chat_consent_provider'
  );
};
