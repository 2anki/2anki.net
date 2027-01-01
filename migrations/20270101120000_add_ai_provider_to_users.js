const { applyReadonlyGrants } = require('./support/readonlyGrants');

// The AI provider an account chose to write its cards. NULL means Anthropic, so
// there is no backfill, and a nullable column with no default is a catalog
// change only. The CHECK is added NOT VALID: every row is NULL, so there is
// nothing to validate, and new writes are still checked. The three provider
// switches start off; a provider is offered only when its switch is on and its
// API key is set.
const PROVIDER_FLAGS = [
  {
    key: 'ai_provider_openai',
    value: false,
    description:
      'OpenAI as an AI card provider. On, with OPENAI_API_KEY set: signed-in accounts can pick OpenAI on /account to write their AI cards from uploads and Notion conversions. Off: OpenAI is not offered, and an account that picked it is refused with no model call and no charge. Flip from /ops only after the quality check passes and the privacy policy lists OpenAI.',
  },
  {
    key: 'ai_provider_gemini',
    value: false,
    description:
      'Gemini (Google) as an AI card provider. On, with GEMINI_API_KEY set: signed-in accounts can pick Gemini on /account to write their AI cards from uploads and Notion conversions. Off: Gemini is not offered, and an account that picked it is refused with no model call and no charge. Flip from /ops only after the quality check passes and the privacy policy lists Google.',
  },
  {
    key: 'ai_provider_mistral',
    value: false,
    description:
      'Mistral as an AI card provider. On, with MISTRAL_API_KEY set: signed-in accounts can pick Mistral on /account to write their AI cards from uploads and Notion conversions. Off: Mistral is not offered, and an account that picked it is refused with no model call and no charge. Flip from /ops only after the quality check passes, the privacy policy lists Mistral, the Mistral account is on a paid plan (the free tier may train on API data), and its training terms and EU hosting are confirmed.',
  },
];

exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('ALTER TABLE users ADD COLUMN ai_provider text');
  await knex.raw(
    "ALTER TABLE users ADD CONSTRAINT users_ai_provider_check CHECK (ai_provider IN ('anthropic', 'openai', 'gemini', 'mistral')) NOT VALID"
  );
  for (const flag of PROVIDER_FLAGS) {
    await knex('feature_flags').insert(flag).onConflict('key').ignore();
  }
  // users has column-level grants for the read-only role, which do not cover a
  // column added later; ai_provider holds no secret, so it is granted.
  await applyReadonlyGrants(knex);
};

// Reverting forgets every account's provider choice with the column; those
// accounts go back to Anthropic.
exports.down = async (knex) => {
  await knex('feature_flags')
    .whereIn(
      'key',
      PROVIDER_FLAGS.map((flag) => flag.key)
    )
    .del();
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('ALTER TABLE users DROP COLUMN IF EXISTS ai_provider');
};
