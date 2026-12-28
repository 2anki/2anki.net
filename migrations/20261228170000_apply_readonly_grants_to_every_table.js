const { applyReadonlyGrants } = require('./support/readonlyGrants');

// Tables created since scripts/prod-readonly-grants.sql last ran on prod,
// lifetime_grants among them, are not readable by the read-only role. This
// applies that script across schema public. Down does nothing: which grants
// existed before cannot be known here, and revoking them would also take back
// what earlier hand runs of the script granted.
exports.up = async (knex) => {
  await applyReadonlyGrants(knex);
};

exports.down = async () => {};
