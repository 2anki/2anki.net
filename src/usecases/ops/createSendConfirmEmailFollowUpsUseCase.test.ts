import { vi } from 'vitest';
import knex, { type Knex } from 'knex';

import { createSendConfirmEmailFollowUpsUseCase } from './createSendConfirmEmailFollowUpsUseCase';
import { confirmEmailNoticeKey } from './SendConfirmEmailNoticesUseCase';

const PLAN_STARTED = '2026-02-01 00:00:00';
const SIGNED_UP_AFTER = '2026-03-01 00:00:00';

let db: Knex;

beforeEach(async () => {
  db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('email');
    t.boolean('email_verified').defaultTo(false);
    t.string('created_at');
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.text('payload');
    t.string('created_at');
  });
  await db.schema.createTable('subscription_recovery_notifications', (t) => {
    t.string('email_hash');
    t.timestamp('notified_at').defaultTo(db.fn.now());
  });
});

afterEach(async () => {
  await db.destroy();
});

async function addPayer(email: string, verified: boolean) {
  await db('users').insert({
    email,
    email_verified: verified,
    created_at: SIGNED_UP_AFTER,
  });
  await db('subscriptions').insert({
    email,
    active: true,
    created_at: PLAN_STARTED,
    payload: JSON.stringify({ id: `sub_${email}`, status: 'active' }),
  });
  await db('subscription_recovery_notifications').insert({
    email_hash: confirmEmailNoticeKey(email),
  });
}

describe('createSendConfirmEmailFollowUpsUseCase', () => {
  it('counts, on the real tables, only first notice recipients still locked out', async () => {
    await addPayer('locked@example.com', false);
    await addPayer('confirmed@example.com', true);
    const send = vi.fn();

    const result = await createSendConfirmEmailFollowUpsUseCase(db, {
      sendConfirmEmailFollowUp: send,
    }).execute(true);

    expect(result).toEqual({
      count: 1,
      failed: 0,
      suppressed: 0,
      alreadyRunning: false,
      dryRun: true,
    });
    expect(send).not.toHaveBeenCalled();
  });
});
