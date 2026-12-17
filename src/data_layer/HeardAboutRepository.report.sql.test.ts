import knexFactory from 'knex';

import { HeardAboutRepository } from './HeardAboutRepository';

describe('HeardAboutRepository report SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new HeardAboutRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('counts answers by UTC month, signup country and source, newest month first', () => {
    expect(repository.buildCountsQuery().toString()).toBe(
      `select to_char("heard_about_answers"."created_at" at time zone 'UTC', 'YYYY-MM') as month, "users"."signup_country" as "country", "heard_about_answers"."source" as "source", count(*) as "count" from "heard_about_answers" inner join "users" on "users"."id" = "heard_about_answers"."owner" group by to_char("heard_about_answers"."created_at" at time zone 'UTC', 'YYYY-MM'), "users"."signup_country", "heard_about_answers"."source" order by "month" desc, "users"."signup_country" asc`
    );
  });

  it('reads the newest written notes without any account identifier', () => {
    expect(repository.buildNotesQuery(200).toString()).toBe(
      `select to_char("heard_about_answers"."created_at" at time zone 'UTC', 'YYYY-MM') as month, "users"."signup_country" as "country", "heard_about_answers"."source" as "source", "heard_about_answers"."detail" as "detail" from "heard_about_answers" inner join "users" on "users"."id" = "heard_about_answers"."owner" where "heard_about_answers"."detail" is not null order by "heard_about_answers"."created_at" desc limit 200`
    );
  });
});
