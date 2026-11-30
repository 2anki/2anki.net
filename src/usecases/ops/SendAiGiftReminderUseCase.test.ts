import { vi } from 'vitest';
import knex, { type Knex } from 'knex';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import {
  AI_GIFT_REMINDER_MIN_CREDITS,
  SendAiGiftReminderUseCase,
} from './SendAiGiftReminderUseCase';
import {
  InMemoryAiGiftReminderRepository,
  type InMemoryReminderAccount,
} from '../../data_layer/AiGiftReminderRepository';
import { EmailService } from '../../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../../services/EmailService/constants';
import { AI_GIFT_CREDITS_EXPIRE_BY } from '../../lib/claude/aiCredits/gift/giftTerms';
import { createPayingAccountCheck } from './createPayingAccountCheck';

const SEND_DAY = new Date('2026-12-03T09:00:00.000Z');
const CLAIMED = new Date('2026-11-28T10:00:00.000Z');

interface SentMessage {
  to: string;
  subject: string;
  html: string;
}

let nextId = 1;

function account(
  overrides: Partial<InMemoryReminderAccount> & { spendUsd?: number } = {}
): InMemoryReminderAccount {
  const id = nextId++;
  return {
    email: `learner${id}@example.com`,
    spendUsd: 0,
    ...overrides,
    grant: {
      id,
      userId: id,
      credits: 100,
      claimedAt: CLAIMED,
      expiresAt: AI_GIFT_CREDITS_EXPIRE_BY,
      firstUsedAt: null,
      ...overrides.grant,
    },
  };
}

let accountsDb: Knex;

async function createAccountTables(db: Knex): Promise<void> {
  await db.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable();
    t.boolean('patreon');
    t.boolean('email_verified').notNullable().defaultTo(true);
    t.timestamp('created_at');
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id').primary();
    t.text('email');
    t.text('linked_email');
    t.boolean('active').notNullable().defaultTo(false);
    t.timestamp('created_at');
    t.text('payload');
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id').primary();
    t.integer('user_id').notNullable();
    t.text('kind').notNullable();
    t.timestamp('expires_at').notNullable();
    t.text('stripe_payment_intent_id');
  });
}

function build(
  options: {
    now?: Date;
    switchOn?: boolean;
    suppressed?: string[];
    lockHeld?: boolean;
  } = {}
) {
  const reminders = new InMemoryAiGiftReminderRepository();
  const record = vi.fn();
  const useCase = new SendAiGiftReminderUseCase({
    reminders,
    mailer: new EmailService('test-key', DEFAULT_SENDER),
    isEmailSuppressed: async (email) =>
      (options.suppressed ?? []).includes(email),
    isPayingAccount: createPayingAccountCheck(accountsDb),
    giftSwitchOn: async () => options.switchOn ?? true,
    lock: {
      runExclusively: async (_key, fn) => {
        if (options.lockHeld === true) return false;
        await fn();
        return true;
      },
    },
    events: { record },
    now: () => options.now ?? SEND_DAY,
  });
  return { useCase, reminders, record };
}

function sentTo(): string[] {
  return send.mock.calls.map(([msg]) => (msg as SentMessage).to);
}

const SEND = { dryRun: false, previewTo: null };

function refusedBySendGrid(code: number) {
  return Object.assign(new Error('Bad Request'), { code });
}

describe('SendAiGiftReminderUseCase', () => {
  afterEach(async () => {
    await accountsDb.destroy();
  });

  beforeEach(async () => {
    accountsDb = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await createAccountTables(accountsDb);
    vi.clearAllMocks();
    send.mockResolvedValue([{ statusCode: 202 }, {}]);
    process.env.DOMAIN = 'https://2anki.net';
  });

  describe('who gets the reminder', () => {
    it('emails an account with an unused grant its full balance', async () => {
      const { useCase, reminders } = build();
      const unused = account();
      reminders.accounts.push(unused);

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 1, failed: 0, refused: null });
      expect(sentTo()).toEqual([unused.email]);
      expect((send.mock.calls[0][0] as SentMessage).subject).toBe(
        'Your 100 free AI credits end on 4 December'
      );
    });

    it('emails an account holding exactly the minimum', async () => {
      const { useCase, reminders } = build();
      const atMinimum = account({
        spendUsd: (100 - AI_GIFT_REMINDER_MIN_CREDITS) * 0.01,
      });
      reminders.accounts.push(atMinimum);

      await useCase.execute(SEND);

      expect(sentTo()).toEqual([atMinimum.email]);
      expect((send.mock.calls[0][0] as SentMessage).subject).toBe(
        `Your ${AI_GIFT_REMINDER_MIN_CREDITS} free AI credits end on 4 December`
      );
    });

    it.each([
      ['too few credits left', account({ spendUsd: 0.6 })],
      ['credits fully spent', account({ spendUsd: 1.0 })],
      ['spent past the grant', account({ spendUsd: 1.4 })],
      ['opted out of these emails', account({ optedOut: true })],
      ['a deleted account', account({ deleted: true })],
      [
        'a grant that already ran out',
        account({
          grant: {
            id: 900,
            userId: 900,
            credits: 100,
            claimedAt: CLAIMED,
            expiresAt: new Date('2026-12-03T08:59:00.000Z'),
          },
        }),
      ],
    ])('leaves out %s', async (_label, left) => {
      const { useCase, reminders } = build();
      reminders.accounts.push(left);

      const result = await useCase.execute(SEND);

      expect(result.count).toBe(0);
      expect(send).not.toHaveBeenCalled();
    });

    it('leaves out a suppressed address and counts it', async () => {
      const bounced = account();
      const { useCase, reminders } = build({ suppressed: [bounced.email] });
      reminders.accounts.push(bounced);

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, suppressed: 1 });
      expect(send).not.toHaveBeenCalled();
    });

    it("names the grant's own end when its seven days run out first", async () => {
      const { useCase, reminders } = build();
      reminders.accounts.push(
        account({
          grant: {
            id: 901,
            userId: 901,
            credits: 100,
            claimedAt: CLAIMED,
            expiresAt: new Date('2026-12-03T18:00:00.000Z'),
          },
        })
      );

      await useCase.execute(SEND);

      expect((send.mock.calls[0][0] as SentMessage).subject).toBe(
        'Your 100 free AI credits end on 3 December'
      );
    });
  });

  describe('sending once', () => {
    it('sends nothing to an account on a second run', async () => {
      const { useCase, reminders } = build();
      reminders.accounts.push(account(), account());

      const first = await useCase.execute(SEND);
      const second = await useCase.execute(SEND);

      expect(first.count).toBe(2);
      expect(second.count).toBe(0);
      expect(send).toHaveBeenCalledTimes(2);
      expect(reminders.claims).toHaveLength(2);
    });

    it('leaves out an account reminded before', async () => {
      const { useCase, reminders } = build();
      const reminded = account();
      reminders.accounts.push(reminded);
      reminders.claims.push({
        userId: reminded.grant.userId,
        token: 'earlier',
      });

      const result = await useCase.execute({ dryRun: true, previewTo: null });

      expect(result.count).toBe(0);
    });

    it('gives the claim back when SendGrid refuses the message, so a rerun can reach the account', async () => {
      const { useCase, reminders } = build();
      const unlucky = account();
      reminders.accounts.push(unlucky);
      send.mockRejectedValueOnce(refusedBySendGrid(400));

      const first = await useCase.execute(SEND);
      const second = await useCase.execute(SEND);

      expect(first).toMatchObject({ count: 0, failed: 1, unconfirmed: 0 });
      expect(second).toMatchObject({ count: 1, failed: 0 });
      expect(sentTo()).toEqual([unlucky.email, unlucky.email]);
      expect(reminders.claims).toHaveLength(1);
    });

    it.each([
      ['a timeout', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })],
      ['a SendGrid 500', refusedBySendGrid(500)],
      ['an error with no code', new Error('unknown')],
    ])(
      'keeps the claim after %s, counts it unconfirmed and never sends twice',
      async (_label, failure) => {
        const { useCase, reminders } = build();
        const maybeSent = account();
        reminders.accounts.push(maybeSent);
        send.mockRejectedValueOnce(failure);

        const first = await useCase.execute(SEND);
        const second = await useCase.execute(SEND);

        expect(first).toMatchObject({ count: 0, failed: 0, unconfirmed: 1 });
        expect(second).toMatchObject({ count: 0, unconfirmed: 0 });
        expect(sentTo()).toEqual([maybeSent.email]);
        expect(reminders.claims).toHaveLength(1);
      }
    );

    it('stops after three failures in a row and says how many were not attempted', async () => {
      const { useCase, reminders } = build();
      reminders.accounts.push(
        account(),
        account(),
        account(),
        account(),
        account()
      );
      send.mockRejectedValue(refusedBySendGrid(403));

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({
        count: 0,
        failed: 3,
        notAttempted: 2,
      });
      expect(send).toHaveBeenCalledTimes(3);
      expect(reminders.claims).toHaveLength(0);
    });

    it('sends nothing while another run holds the lock', async () => {
      const { useCase, reminders, record } = build({ lockHeld: true });
      reminders.accounts.push(account());

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, alreadyRunning: true });
      expect(send).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });

    it('records the batch for the delivery read', async () => {
      const { useCase, reminders, record } = build();
      reminders.accounts.push(account());

      await useCase.execute(SEND);

      expect(record).toHaveBeenCalledWith({
        name: 'email_batch_sent',
        props: expect.objectContaining({
          campaign: 'ai_gift_reminder',
          count: 1,
        }),
      });
    });
  });

  describe('paying accounts', () => {
    async function insertUser(
      grantHolder: InMemoryReminderAccount,
      patreon = false
    ): Promise<void> {
      await accountsDb('users').insert({
        id: grantHolder.grant.userId,
        email: grantHolder.email,
        patreon,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
      });
    }

    it('leaves out a subscriber who holds a gift, and counts it', async () => {
      const { useCase, reminders } = build();
      const subscriber = account();
      reminders.accounts.push(subscriber);
      await insertUser(subscriber);
      await accountsDb('subscriptions').insert({
        email: subscriber.email,
        active: true,
      });

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, paying: 1 });
      expect(send).not.toHaveBeenCalled();
    });

    it('leaves out an account whose subscription was paid from another address and linked to it', async () => {
      const { useCase, reminders } = build();
      const linked = account();
      reminders.accounts.push(linked);
      await insertUser(linked);
      await accountsDb('subscriptions').insert({
        email: 'payer@example.com',
        linked_email: linked.email,
        active: true,
      });

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, paying: 1 });
    });

    it('leaves out a pass holder', async () => {
      const { useCase, reminders } = build();
      const passHolder = account();
      reminders.accounts.push(passHolder);
      await insertUser(passHolder);
      await accountsDb('user_passes').insert({
        user_id: passHolder.grant.userId,
        kind: '7d',
        expires_at: new Date('2026-12-08T00:00:00.000Z'),
      });

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, paying: 1 });
      expect(send).not.toHaveBeenCalled();
    });

    it('leaves out a lifetime account', async () => {
      const { useCase, reminders } = build();
      reminders.accounts.push(account({ patreon: true }));

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, paying: 1 });
    });

    it('emails a lapsed subscriber whose pass has also run out', async () => {
      const { useCase, reminders } = build();
      const lapsed = account();
      reminders.accounts.push(lapsed);
      await insertUser(lapsed);
      await accountsDb('subscriptions').insert({
        email: lapsed.email,
        active: false,
      });
      await accountsDb('user_passes').insert({
        user_id: lapsed.grant.userId,
        kind: '24h',
        expires_at: new Date('2026-11-20T00:00:00.000Z'),
      });

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 1, paying: 0 });
      expect(sentTo()).toEqual([lapsed.email]);
    });

    it('counts paying accounts on a dry run as well', async () => {
      const { useCase, reminders } = build();
      reminders.accounts.push(account(), account({ patreon: true }));

      const result = await useCase.execute({ dryRun: true, previewTo: null });

      expect(result).toMatchObject({ count: 1, paying: 1 });
    });
  });

  describe('dry run', () => {
    it('counts recipients and previews the email for the ops account without sending', async () => {
      const { useCase, reminders, record } = build();
      reminders.accounts.push(account(), account({ spendUsd: 0.9 }));

      const result = await useCase.execute({
        dryRun: true,
        previewTo: 'ops@example.com',
      });

      expect(result).toMatchObject({ dryRun: true, count: 1, refused: null });
      expect(result.preview?.subject).toBe(
        'Your 100 free AI credits end on 4 December'
      );
      expect(result.preview?.text).toContain(
        'They end on 4 December 2026 at 22:00 UTC.'
      );
      expect(send).not.toHaveBeenCalled();
      expect(reminders.claims).toHaveLength(0);
      expect(record).not.toHaveBeenCalled();
    });

    it('says a send would be refused once the gift has ended', async () => {
      const { useCase } = build({ now: AI_GIFT_CREDITS_EXPIRE_BY });

      const result = await useCase.execute({ dryRun: true, previewTo: null });

      expect(result.refused).toBe('gift_ended');
    });
  });

  describe('refusing to send', () => {
    it('sends nothing after the gift has ended', async () => {
      const { useCase, reminders } = build({
        now: new Date('2026-12-04T22:00:00.000Z'),
      });
      reminders.accounts.push(
        account({
          grant: {
            id: 902,
            userId: 902,
            credits: 100,
            claimedAt: CLAIMED,
            expiresAt: new Date('2026-12-05T00:00:00.000Z'),
          },
        })
      );

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, refused: 'gift_ended' });
      expect(send).not.toHaveBeenCalled();
      expect(reminders.claims).toHaveLength(0);
    });

    it('sends nothing while the gift switch is off, since the credits cannot be spent', async () => {
      const { useCase, reminders } = build({ switchOn: false });
      reminders.accounts.push(account());

      const result = await useCase.execute(SEND);

      expect(result).toMatchObject({ count: 0, refused: 'gift_off' });
      expect(send).not.toHaveBeenCalled();
    });
  });
});
