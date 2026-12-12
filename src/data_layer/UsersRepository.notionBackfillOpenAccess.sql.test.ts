import knex from 'knex';

import UsersRepository from './UsersRepository';

const db = knex({ client: 'pg' });
const repo = new UsersRepository(db);

afterAll(async () => {
  await db.destroy();
});

const openAccessGuards = [
  'not exists (select 1 from "access_tokens" as "at" where "at"."owner" = "u"."id")',
  'not exists (select 1 from "mcp_access_tokens" as "mat" where "mat"."user_id" = "u"."id" and "mat"."revoked_at" is null)',
  'not exists (select 1 from "mcp_refresh_tokens" as "mrt" where "mrt"."user_id" = "u"."id" and "mrt"."revoked_at" is null)',
  'not exists (select 1 from "mcp_authorization_codes" as "mac" where "mac"."user_id" = "u"."id" and "mac"."consumed_at" is null)',
  'not exists (select 1 from "email_change_tokens" as "ect" where "ect"."user_id" = "u"."id" and "ect"."consumed_at" is null)',
];

describe('UsersRepository Notion backfill skips accounts with open access', () => {
  it.each(openAccessGuards)(
    'leaves out of the page an account with %s failing',
    (guard) => {
      const { sql } = repo
        .buildNotionProvenAccountsPageQuery(0, 500)
        .toSQL()
        .toNative();

      expect(sql).toContain(guard);
    }
  );

  it.each(openAccessGuards)('rechecks at write time that %s holds', (guard) => {
    const { sql } = repo
      .buildConfirmNotionProvenAccountsQuery([3])
      .toSQL()
      .toNative();

    expect(sql).toContain(guard);
  });
});
