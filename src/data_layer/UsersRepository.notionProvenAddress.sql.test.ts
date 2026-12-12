import knex from 'knex';

import UsersRepository from './UsersRepository';

const db = knex({ client: 'pg' });
const repo = new UsersRepository(db);

afterAll(async () => {
  await db.destroy();
});

const notionProvesAddress = (
  unverifiedBinding: string,
  signupOriginBinding: string
) =>
  'inner join "notion_tokens" as "nt" on "nt"."owner" = "u"."id" ' +
  `where "u"."email_verified" = ${unverifiedBinding} ` +
  `and "u"."signup_origin" = ${signupOriginBinding} ` +
  "and lower(trim(nt.notion_owner -> 'user' -> 'person' ->> 'email')) = lower(trim(u.email)) " +
  "and nt.notion_owner -> 'user' -> 'person' ->> 'email_verified' = 'true' " +
  'and not exists (select 1 from "subscriptions" as "s" where lower(trim(s.email)) = lower(trim(u.email)))';

describe('UsersRepository Notion-proven address backfill SQL', () => {
  it('pages through unconfirmed accounts created through Notion whose own address Notion verified, in id order', () => {
    const { sql, bindings } = repo
      .buildNotionProvenAccountsPageQuery(40, 500)
      .toSQL()
      .toNative();

    expect(sql).toBe(
      `select "u"."id" from "users" as "u" ${notionProvesAddress('$1', '$2')} and "u"."id" > $3 order by "u"."id" asc limit $4`
    );
    expect(bindings).toEqual([false, 'notion_oauth', 40, 500]);
  });

  it('confirms only the given accounts that still meet every condition at write time', () => {
    const { sql, bindings } = repo
      .buildConfirmNotionProvenAccountsQuery([3, 7])
      .toSQL()
      .toNative();

    expect(sql).toBe(
      `update "users" set "email_verified" = $1 where "id" in (select "u"."id" from "users" as "u" ${notionProvesAddress('$2', '$3')} and "u"."id" in ($4, $5))`
    );
    expect(bindings).toEqual([true, false, 'notion_oauth', 3, 7]);
  });
});
