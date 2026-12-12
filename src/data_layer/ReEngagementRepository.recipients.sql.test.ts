import knexFactory from 'knex';

import { ReEngagementRepository } from './ReEngagementRepository';

describe('ReEngagementRepository recipients SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new ReEngagementRepository(pg);
  const now = new Date('2026-12-10T12:00:00.000Z');
  const sql = () => repository.buildUsersToEmailQuery(now).toString();

  afterAll(async () => {
    await pg.destroy();
  });

  it('takes accounts created between four and three days before the given time', () => {
    const native = repository.buildUsersToEmailQuery(now).toSQL().toNative();

    expect(native.sql).toContain(
      '"users"."created_at" >= $1 and "users"."created_at" < $2'
    );
    expect(native.bindings.slice(0, 2)).toEqual([
      new Date('2026-12-06T12:00:00.000Z'),
      new Date('2026-12-07T12:00:00.000Z'),
    ]);
  });

  it('leaves out an account with a deck event under its id', () => {
    expect(sql()).toContain(
      `not exists (select * from "events" where events.user_id = users.id and "events"."name" in ('conversion_succeeded', 'anonymous_partial_claimed', 'deck_downloaded', 'mcp_tool_called', 'native_deck_converted', 'native_deck_exported') limit 1)`
    );
  });

  it('takes only accounts whose address was confirmed', () => {
    expect(sql()).toContain('"users"."email_verified" = true');
  });

  it('does not take a connected Notion workspace as proof of the address', () => {
    expect(sql()).not.toContain('notion_tokens');
  });

  it('leaves out an account with cards counted this month', () => {
    expect(sql()).toContain('"users"."cards_used_this_month" = 0');
  });

  it('leaves out an account that still has a stored upload', () => {
    expect(sql()).toContain(
      'not exists (select * from "uploads" where uploads.owner = users.id limit 1)'
    );
  });

  it('leaves out an account the email already went to', () => {
    expect(sql()).toContain(
      'not exists (select * from "re_engagement_emails" where re_engagement_emails.user_id = users.id limit 1)'
    );
  });

  it('leaves out an account that opted out of marketing email', () => {
    expect(sql()).toContain(
      'not exists (select * from "email_preferences" where email_preferences.user_id = users.id and "email_preferences"."marketing_opt_out" = true limit 1)'
    );
  });

  it('gives back a send record by its token', () => {
    expect(repository.buildReleaseSendQuery('tok-1').toString()).toBe(
      `delete from "re_engagement_emails" where "token" = 'tok-1'`
    );
  });
});
