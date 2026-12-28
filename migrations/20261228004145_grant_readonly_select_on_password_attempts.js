const GRANT_IF_ROLE_EXISTS = `DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') THEN
    GRANT SELECT ON public.password_attempts TO readonly_checks;
  END IF;
END
$grant$`;

const REVOKE_IF_ROLE_EXISTS = `DO $revoke$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') THEN
    REVOKE SELECT ON public.password_attempts FROM readonly_checks;
  END IF;
END
$revoke$`;

// password_attempts was created after scripts/prod-readonly-grants.sql last
// ran, so the read-only role behind scripts/prod-sql.sh cannot read it. Its
// columns (id, subject_hash, created_at) hold none of that script's hidden
// columns, so the whole-table grant is the one the script would give. Dev and
// CI databases have no readonly_checks role, and there this is a no-op.
exports.up = async (knex) => {
  await knex.raw(GRANT_IF_ROLE_EXISTS);
};

exports.down = async (knex) => {
  await knex.raw(REVOKE_IF_ROLE_EXISTS);
};
