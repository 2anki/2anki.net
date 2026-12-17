import knex, { type Knex } from 'knex';
import { vi, type Mocked } from 'vitest';

const sgSend = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: sgSend };
  return { ...sgMailMock, default: sgMailMock };
});

import { sendReEngagementEmails } from './sendReEngagementEmails';
import {
  InMemoryReEngagementRepository,
  ReEngagementRepository,
} from '../../../../data_layer/ReEngagementRepository';
import { InMemorySuppressionEventsRepository } from '../../../../data_layer/SuppressionEventsRepository';
import {
  EmailService,
  type IEmailService,
} from '../../../../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../../../../services/EmailService/constants';
import { emailHash } from '../../../emailHash';

function buildEmailService(): Mocked<IEmailService> {
  return {
    sendConversionEmail: vi.fn(),
    sendConversionLinkEmail: vi.fn(),
    sendContactEmail: vi.fn(),
    sendSubscriptionCancelledEmail: vi.fn(),
    sendSubscriptionScheduledCancellationEmail: vi.fn(),
    sendSubscriptionResumingSoonEmail: vi.fn().mockResolvedValue(undefined),
    sendMagicLinkEmail: vi.fn(),
    sendReEngagementEmail: vi.fn().mockResolvedValue({ suppressed: false }),
    sendInactivityWarningEmail: vi.fn().mockResolvedValue(undefined),
    sendAbandonedCheckoutRecoveryEmail: vi
      .fn()
      .mockResolvedValue({ suppressed: false }),
    sendPassEndingEmail: vi.fn().mockResolvedValue(undefined),
    sendSemesterPassEndingEmail: vi.fn().mockResolvedValue(undefined),
    sendSemesterRenewalEmail: vi.fn().mockResolvedValue(undefined),
    sendParserCanaryAlert: vi.fn().mockResolvedValue(undefined),
    sendAiSpendAlertEmail: vi.fn().mockResolvedValue(undefined),
    sendOpsAlertEmail: vi.fn().mockResolvedValue(undefined),
    sendNotionReconnectEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendPassClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendAnonymousPassClaimEmail: vi.fn().mockResolvedValue(undefined),
    sendContactConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionRecoveryEmail: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailNotice: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailFollowUp: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: vi.fn().mockResolvedValue(false),
    sendEmailChangeConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendEmailChangeNotificationEmail: vi.fn().mockResolvedValue(undefined),
    sendLowRatingFeedbackEmail: vi.fn().mockResolvedValue(undefined),
  };
}

describe('sendReEngagementEmails', () => {
  it('sends an email for each eligible user', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([
      { id: 1, name: 'Alice', email: 'alice@example.com' },
      { id: 2, name: 'Bob', email: 'bob@example.com' },
    ]);
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).toHaveBeenCalledTimes(2);
    expect(emailService.sendReEngagementEmail).toHaveBeenCalledWith(
      'alice@example.com',
      'Alice',
      expect.any(String)
    );
    expect(emailService.sendReEngagementEmail).toHaveBeenCalledWith(
      'bob@example.com',
      'Bob',
      expect.any(String)
    );
  });

  it('records the send in the repository before emailing', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([{ id: 3, name: 'Carol', email: 'carol@example.com' }]);
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);

    const emails = repo.getEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0].userId).toBe(3);
    expect(emails[0].token).toHaveLength(64);
  });

  it('generates a unique 64-character hex token per user', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([
      { id: 4, name: 'Dave', email: 'dave@example.com' },
      { id: 5, name: 'Eve', email: 'eve@example.com' },
    ]);
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);

    const emails = repo.getEmails();
    const tokens = emails.map((e) => e.token);
    expect(tokens[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it('does nothing when there are no eligible users', async () => {
    const repo = new InMemoryReEngagementRepository();
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).not.toHaveBeenCalled();
    expect(repo.getEmails()).toHaveLength(0);
  });

  it('does not email a user already marked as sent', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([{ id: 6, name: 'Frank', email: 'frank@example.com' }]);
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);
    await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).toHaveBeenCalledTimes(1);
  });

  it('continues to next user when sendReEngagementEmail throws', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([
      { id: 7, name: 'Grace', email: 'grace@example.com' },
      { id: 8, name: 'Heidi', email: 'heidi@example.com' },
    ]);
    const emailService = buildEmailService();
    emailService.sendReEngagementEmail
      .mockRejectedValueOnce(new Error('SendGrid error'))
      .mockResolvedValueOnce({ suppressed: false });

    await expect(
      sendReEngagementEmails(repo, emailService)
    ).resolves.toMatchObject({ count: expect.any(Number) });
    expect(emailService.sendReEngagementEmail).toHaveBeenCalledTimes(2);
  });

  it('skips accounts whose email is not an address without calling the provider', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([
      { id: 9, name: 'Ivan', email: '4791234567' },
      { id: 10, name: 'Judy', email: 'judy@example.com' },
      { id: 11, name: 'Mallory', email: 'mallory@gmail' },
    ]);
    const emailService = buildEmailService();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).toHaveBeenCalledTimes(1);
    expect(emailService.sendReEngagementEmail).toHaveBeenCalledWith(
      'judy@example.com',
      'Judy',
      expect.any(String)
    );
    expect(repo.getEmails().map((e) => e.userId)).toEqual([10]);
    expect(result).toEqual({ count: 1 });
    expect(info.mock.calls).toEqual([
      ['[re-engagement] skipped 2 account(s) without a valid email address'],
    ]);
    expect(error).not.toHaveBeenCalled();
    info.mockRestore();
    error.mockRestore();
  });

  it('mails the same trimmed lowercase address it checked', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([{ id: 13, name: 'Olivia', email: ' Olivia@Example.com ' }]);
    const emailService = buildEmailService();

    await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).toHaveBeenCalledWith(
      'olivia@example.com',
      'Olivia',
      expect.any(String)
    );
  });

  it('skips a stored address that holds a character that does not print', async () => {
    const repo = new InMemoryReEngagementRepository();
    const zeroWidthSpace = String.fromCodePoint(0x200b);
    repo.seedUsers([
      { id: 14, name: 'Peggy', email: `peggy${zeroWidthSpace}@example.com` },
    ]);
    const emailService = buildEmailService();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const result = await sendReEngagementEmails(repo, emailService);

    expect(emailService.sendReEngagementEmail).not.toHaveBeenCalled();
    expect(result).toEqual({ count: 0 });
    info.mockRestore();
  });

  it('logs nothing about skipping when every address is valid', async () => {
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([{ id: 12, name: 'Niaj', email: 'niaj@example.com' }]);
    const emailService = buildEmailService();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await sendReEngagementEmails(repo, emailService);

    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe('sendReEngagementEmails: who gets the email', () => {
  const now = new Date('2026-12-10T12:00:00.000Z');
  const dayMs = 24 * 60 * 60 * 1000;
  const daysAgo = (days: number) => new Date(now.getTime() - days * dayMs);
  let database: Knex;
  let emailService: Mocked<IEmailService>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    emailService = buildEmailService();
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('name').notNullable();
      t.text('email').notNullable();
      t.timestamp('created_at').notNullable();
      t.integer('cards_used_this_month').notNullable().defaultTo(0);
      t.boolean('email_verified').notNullable().defaultTo(false);
    });
    await database.schema.createTable('uploads', (t) => {
      t.increments('id').primary();
      t.integer('owner').notNullable();
    });
    await database.schema.createTable('events', (t) => {
      t.increments('id').primary();
      t.text('name').notNullable();
      t.integer('user_id');
    });
    await database.schema.createTable('re_engagement_emails', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable();
      t.text('token').notNullable();
    });
    await database.schema.createTable('email_preferences', (t) => {
      t.integer('user_id').primary();
      t.boolean('marketing_opt_out').notNullable().defaultTo(false);
    });
    await database.schema.createTable('notion_tokens', (t) => {
      t.integer('owner').primary();
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await database.destroy();
  });

  async function addAccount(
    name: string,
    account: { createdAt?: Date; cardsUsed?: number; verified?: boolean } = {}
  ): Promise<number> {
    const [row] = await database('users')
      .insert({
        name,
        email: `${name.toLowerCase()}@example.com`,
        created_at: account.createdAt ?? daysAgo(3.5),
        cards_used_this_month: account.cardsUsed ?? 0,
        email_verified: account.verified ?? true,
      })
      .returning('id');
    return row.id;
  }

  async function emailedNames(): Promise<string[]> {
    await sendReEngagementEmails(
      new ReEngagementRepository(database),
      emailService
    );
    return emailService.sendReEngagementEmail.mock.calls.map(
      ([, name]) => name
    );
  }

  it('emails an account that signed up three days ago and has made nothing', async () => {
    await addAccount('Nora');

    expect(await emailedNames()).toEqual(['Nora']);
  });

  it.each([
    ['converted a file or a Notion page', 'conversion_succeeded'],
    ['claimed a deck made before signing up', 'anonymous_partial_claimed'],
    ['downloaded a deck', 'deck_downloaded'],
    ['used the connector in an assistant', 'mcp_tool_called'],
    ['converted a deck in the app', 'native_deck_converted'],
    ['exported a deck from the app', 'native_deck_exported'],
  ])('does not email an account that %s', async (_what, eventName) => {
    const userId = await addAccount('Omar');
    await database('events').insert({ name: eventName, user_id: userId });

    expect(await emailedNames()).toEqual([]);
  });

  it('does not email an account with cards counted this month', async () => {
    await addAccount('Priya', { cardsUsed: 12 });

    expect(await emailedNames()).toEqual([]);
  });

  it('does not email an account that still has a stored upload', async () => {
    const userId = await addAccount('Quinn');
    await database('uploads').insert({ owner: userId });

    expect(await emailedNames()).toEqual([]);
  });

  it('emails an account whose only events are visits', async () => {
    const userId = await addAccount('Rosa');
    await database('events').insert([
      { name: 'account_created', user_id: userId },
      { name: 'upload_page_viewed', user_id: userId },
    ]);

    expect(await emailedNames()).toEqual(['Rosa']);
  });

  it('does not count a deck made by another account', async () => {
    const maker = await addAccount('Sven', { createdAt: daysAgo(30) });
    await addAccount('Tess');
    await database('events').insert({
      name: 'conversion_succeeded',
      user_id: maker,
    });

    expect(await emailedNames()).toEqual(['Tess']);
  });

  it.each([
    ['two and a half days ago', 2.5],
    ['four and a half days ago', 4.5],
  ])('does not email an account created %s', async (_when, days) => {
    await addAccount('Uma', { createdAt: daysAgo(days) });

    expect(await emailedNames()).toEqual([]);
  });

  it('does not email an account that opted out of marketing email', async () => {
    const userId = await addAccount('Vera');
    await database('email_preferences').insert({
      user_id: userId,
      marketing_opt_out: true,
    });

    expect(await emailedNames()).toEqual([]);
  });

  it('does not email an account whose address was never confirmed', async () => {
    await addAccount('Xena', { verified: false });

    expect(await emailedNames()).toEqual([]);
  });

  it('does not email an unconfirmed account because it connected a Notion workspace', async () => {
    const userId = await addAccount('Nadia', { verified: false });
    await database('notion_tokens').insert({ owner: userId });

    expect(await emailedNames()).toEqual([]);
  });

  it('emails a confirmed account and skips an unconfirmed one in the same run', async () => {
    await addAccount('Yara');
    await addAccount('Zeno', { verified: false });

    expect(await emailedNames()).toEqual(['Yara']);
  });

  it('emails an account once across two runs', async () => {
    await addAccount('Wim');

    await emailedNames();

    expect(await emailedNames()).toEqual(['Wim']);
  });
});

describe('sendReEngagementEmails: suppressed addresses', () => {
  let suppressions: InMemorySuppressionEventsRepository;
  let emailService: EmailService;

  beforeEach(() => {
    sgSend.mockClear();
    suppressions = new InMemorySuppressionEventsRepository();
    emailService = new EmailService('test-key', DEFAULT_SENDER, (email) =>
      suppressions.isSuppressed(emailHash(email))
    );
  });

  async function suppress(email: string, eventType: string): Promise<void> {
    await suppressions.record({
      emailHash: emailHash(email),
      eventType,
      sgEventId: `sg-${email}-${eventType}`,
      eventAt: new Date('2026-12-01T00:00:00.000Z'),
    });
  }

  function recipients(): string[] {
    return sgSend.mock.calls.map(([msg]) => (msg as { to: string }).to);
  }

  it.each(['bounce', 'dropped', 'spamreport'])(
    'does not send to an address whose last event is %s',
    async (eventType) => {
      await suppress('gone@example.com', eventType);
      const repo = new InMemoryReEngagementRepository();
      repo.seedUsers([{ id: 1, name: 'Gone', email: 'gone@example.com' }]);

      const result = await sendReEngagementEmails(repo, emailService);

      expect(sgSend).not.toHaveBeenCalled();
      expect(result).toEqual({ count: 0 });
    }
  );

  it('still sends to an address whose last event is a temporary block', async () => {
    await suppress('held@example.com', 'blocked');
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([{ id: 1, name: 'Held', email: 'held@example.com' }]);

    const result = await sendReEngagementEmails(repo, emailService);

    expect(recipients()).toEqual(['held@example.com']);
    expect(result).toEqual({ count: 1 });
  });

  it('releases the send record of a skipped address so the log holds only sent mail', async () => {
    await suppress('gone@example.com', 'bounce');
    const repo = new InMemoryReEngagementRepository();
    repo.seedUsers([
      { id: 1, name: 'Gone', email: 'gone@example.com' },
      { id: 2, name: 'Here', email: 'here@example.com' },
    ]);

    const result = await sendReEngagementEmails(repo, emailService);

    expect(recipients()).toEqual(['here@example.com']);
    expect(result).toEqual({ count: 1 });
    expect(repo.getEmails().map((email) => email.userId)).toEqual([2]);
  });
});
