const migration = require('../../migrations/20261228004145_grant_readonly_select_on_password_attempts.js');

const ROLE_GUARD =
  "IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks') THEN";

describe('20261228004145 grant readonly_checks SELECT on password_attempts', () => {
  let capturedSql: string[];

  const recordingKnex = () => ({
    raw: (sql: string) => {
      capturedSql.push(sql);
      return Promise.resolve();
    },
  });

  beforeEach(() => {
    capturedSql = [];
  });

  it('grants SELECT only, and only when the read-only role exists', async () => {
    await migration.up(recordingKnex());

    expect(capturedSql).toEqual([
      [
        'DO $grant$',
        'BEGIN',
        `  ${ROLE_GUARD}`,
        '    GRANT SELECT ON public.password_attempts TO readonly_checks;',
        '  END IF;',
        'END',
        '$grant$',
      ].join('\n'),
    ]);
  });

  it('revokes the same SELECT on rollback, behind the same guard', async () => {
    await migration.down(recordingKnex());

    expect(capturedSql).toEqual([
      [
        'DO $revoke$',
        'BEGIN',
        `  ${ROLE_GUARD}`,
        '    REVOKE SELECT ON public.password_attempts FROM readonly_checks;',
        '  END IF;',
        'END',
        '$revoke$',
      ].join('\n'),
    ]);
  });
});
