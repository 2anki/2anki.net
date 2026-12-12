import knex from 'knex';

import UsersRepository from './UsersRepository';

const db = knex({ client: 'pg' });
const repo = new UsersRepository(db);

afterAll(async () => {
  await db.destroy();
});

const notionProvesAddress = (unverifiedBinding: string) =>
  'inner join "notion_tokens" as "nt" on "nt"."owner" = "u"."id" ' +
  `where "u"."email_verified" = ${unverifiedBinding} ` +
  "and lower(trim(nt.notion_owner -> 'user' -> 'person' ->> 'email')) = lower(trim(u.email)) " +
  "and nt.notion_owner -> 'user' -> 'person' ->> 'email_verified' = 'true' " +
  'and not exists (select 1 from "subscriptions" as "s" where lower(trim(s.email)) = lower(trim(u.email)))';

describe('UsersRepository Notion-proven address backfill SQL', () => {
  it('pages through unconfirmed accounts whose own address Notion verified, in id order', () => {
    const { sql, bindings } = repo
      .buildNotionProvenAccountsPageQuery(40, 500)
      .toSQL()
      .toNative();

    expect(sql).toBe(
      `select "u"."id" from "users" as "u" ${notionProvesAddress('$1')} and "u"."id" > $2 order by "u"."id" asc limit $3`
    );
    expect(bindings).toEqual([false, 40, 500]);
  });

  it('confirms only the given accounts that still meet every condition at write time', () => {
    const { sql, bindings } = repo
      .buildConfirmNotionProvenAccountsQuery([3, 7])
      .toSQL()
      .toNative();

    expect(sql).toBe(
      `update "users" set "email_verified" = $1 where "id" in (select "u"."id" from "users" as "u" ${notionProvesAddress('$2')} and "u"."id" in ($3, $4))`
    );
    expect(bindings).toEqual([true, false, 3, 7]);
  });
});
