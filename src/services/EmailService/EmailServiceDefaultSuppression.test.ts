import knex, { type Knex } from 'knex';
import { vi } from 'vitest';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

const database = vi.hoisted(() => ({ current: null as Knex | null }));

vi.mock('../../data_layer', () => ({
  getDatabase: () => database.current,
}));

import { getDefaultEmailService } from './EmailService';
import { emailHash } from '../../lib/emailHash';

describe('getDefaultEmailService suppression wiring', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    send.mockClear();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
    database.current = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.current.schema.createTable('suppression_events', (t) => {
      t.increments('id').primary();
      t.text('email_hash').notNullable();
      t.text('event_type').notNullable();
      t.text('sg_event_id').notNullable().unique();
      t.timestamp('event_at').notNullable();
    });
    await database.current.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.text('email').notNullable();
      t.text('language');
    });
    await database.current('suppression_events').insert({
      email_hash: emailHash('gone@example.com'),
      event_type: 'bounce',
      sg_event_id: 'sg-1',
      event_at: new Date('2026-12-01T00:00:00.000Z'),
    });
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await database.current?.destroy();
    database.current = null;
  });

  it.each([
    [
      'day-three email',
      (to: string) =>
        getDefaultEmailService().sendReEngagementEmail(to, 'Ada', 'tok-1'),
    ],
    [
      'inactivity warning',
      (to: string) =>
        getDefaultEmailService().sendInactivityWarningEmail(
          to,
          'tok-2',
          new Date('2026-12-27T10:00:00Z'),
          null
        ),
    ],
    [
      'abandoned checkout recovery',
      (to: string) =>
        getDefaultEmailService().sendAbandonedCheckoutRecoveryEmail(
          to,
          'tok-3'
        ),
    ],
  ])(
    'keeps the %s from an address on the stored suppression list',
    async (_name, run) => {
      const skipped = await run('gone@example.com');
      const delivered = await run('here@example.com');

      expect(skipped).toEqual({ suppressed: true });
      expect(delivered).toEqual({ suppressed: false });
      expect(
        send.mock.calls.map(([msg]) => (msg as { to: string }).to)
      ).toEqual(['here@example.com']);
    }
  );

  it('logs the category of a skipped send so each campaign can be counted', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await getDefaultEmailService().sendReEngagementEmail(
      'gone@example.com',
      'Ada',
      'tok-4'
    );

    expect(info).toHaveBeenCalledWith('email.send.suppressed', {
      recipient_hash: emailHash('gone@example.com'),
      category: 're-engagement',
    });
    info.mockRestore();
  });

  it('keeps a password reset from a suppressed address, as before', async () => {
    await getDefaultEmailService().sendMagicLinkEmail(
      'gone@example.com',
      'tok-5',
      'password_reset'
    );
    await getDefaultEmailService().sendMagicLinkEmail(
      'here@example.com',
      'tok-6',
      'password_reset'
    );

    expect(send.mock.calls.map(([msg]) => (msg as { to: string }).to)).toEqual([
      'here@example.com',
    ]);
  });
});
