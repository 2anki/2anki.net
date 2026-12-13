import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

describe('InactivityEmailRepository ever-paid exemption SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  const queries: Array<[string, () => string, string]> = [
    [
      'warning',
      () => repository.buildUsersToNotifyQuery(500).toString(),
      'users',
    ],
    [
      'deletion after a warning',
      () => repository.buildUsersToDeleteQuery(100).toString(),
      'u',
    ],
    [
      'dead-address deletion',
      () => repository.buildDeadAddressCandidatesQuery(100).toString(),
      'u',
    ],
  ];

  const everPaidGuards = (user: string) => [
    `${user}.patreon IS NOT TRUE`,
    `${user}.ankify_access IS NOT TRUE`,
    `${user}.stripe_customer_id IS NULL`,
    `not exists (select * from "subscriptions" where lower(trim(subscriptions.email)) = lower(trim(${user}.email)) limit 1)`,
    `not exists (select * from "subscriptions" where lower(trim(subscriptions.linked_email)) = lower(trim(${user}.email)) limit 1)`,
    `not exists (select * from "subscriptions" where subscriptions.payload->'metadata'->>'user_id' = ${user}.id::text limit 1)`,
    `not exists (select * from "subscriptions_developer" where subscriptions_developer.user_id = ${user}.id limit 1)`,
    `not exists (select * from "subscriptions_developer" where lower(trim(subscriptions_developer.email)) = lower(trim(${user}.email)) limit 1)`,
    `not exists (select * from "user_passes" where user_passes.user_id = ${user}.id limit 1)`,
    `not exists (select * from "anonymous_passes" where anonymous_passes.claimed_by_user_id = ${user}.id limit 1)`,
    `not exists (select * from "anonymous_passes" where anonymous_passes.buyer_email_hash = encode(sha256(convert_to(lower(trim(${user}.email)), 'UTF8')), 'hex') limit 1)`,
    `not exists (select * from "day_pass_credits" where day_pass_credits.user_id = ${user}.id limit 1)`,
    `not exists (select * from "ai_credit_grants" where ai_credit_grants.user_id = ${user}.id limit 1)`,
    `not exists (select * from "apple_transactions" where apple_transactions.user_id = ${user}.id limit 1)`,
  ];

  it.each(queries)(
    'leaves every account that ever paid out of the %s query',
    (_label, buildSql, user) => {
      const sql = buildSql();

      for (const guard of everPaidGuards(user)) {
        expect(sql).toContain(guard);
      }
    }
  );

  it.each(queries)(
    'does not narrow the %s exemption to plans, passes or tiers still in force',
    (_label, buildSql) => {
      const sql = buildSql();

      expect(sql).not.toContain('"subscriptions"."active"');
      expect(sql).not.toContain('"subscriptions_developer"."active"');
      expect(sql).not.toContain('user_passes.expires_at');
    }
  );
});
