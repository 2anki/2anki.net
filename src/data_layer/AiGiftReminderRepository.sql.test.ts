import knex from 'knex';

import { AiGiftReminderRepository } from './AiGiftReminderRepository';

const db = knex({ client: 'pg' });
const repo = new AiGiftReminderRepository(db);
const NOW = new Date('2026-12-03T09:00:00.000Z');

afterAll(async () => {
  await db.destroy();
});

describe('AiGiftReminderRepository generated SQL', () => {
  it('reads running grants with their cost, leaving out opted out and already reminded accounts', () => {
    const { sql, bindings } = repo.buildCandidatesQuery(NOW).toSQL().toNative();

    expect(sql).toBe(
      'select "ai_credit_gifts"."id" as "gift_id", "ai_credit_gifts"."user_id", "users"."email", "users"."patreon", "ai_credit_gifts"."credits", "ai_credit_gifts"."claimed_at", "ai_credit_gifts"."expires_at", "ai_credit_gifts"."first_used_at", ' +
        `(select coalesce(sum((events.props->>'cost_usd')::numeric), 0) from "events" where "events"."name" = $1 and events.user_id = ai_credit_gifts.user_id and events.created_at >= ai_credit_gifts.claimed_at and events.props->>'gift_id' = ai_credit_gifts.id::text) as "spend_usd" ` +
        'from "ai_credit_gifts" inner join "users" on "users"."id" = "ai_credit_gifts"."user_id" ' +
        'where "ai_credit_gifts"."claimed_at" <= $2 and "ai_credit_gifts"."expires_at" > $3 ' +
        'and not exists (select * from "email_preferences" where email_preferences.user_id = users.id and "email_preferences"."marketing_opt_out" = $4 limit $5) ' +
        'and not exists (select * from "pass_winback_notifications" where pass_winback_notifications.user_id = users.id and "pass_winback_notifications"."campaign" = $6 limit $7) ' +
        'order by "ai_credit_gifts"."id" asc'
    );
    expect(bindings).toEqual([
      'ai_usage_recorded',
      NOW,
      NOW,
      true,
      1,
      'ai_gift_reminder',
      1,
    ]);
  });
});
