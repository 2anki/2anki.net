import { vi } from 'vitest';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import {
  CONFIRM_EMAIL_FOLLOW_UP_SUBJECT,
  getDefaultEmailService,
} from './EmailService';
import {
  CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE,
  EMAIL_CATEGORIES,
} from './constants';

interface SentMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  categories?: string[];
}

const lastMessage = () =>
  send.mock.calls[send.mock.calls.length - 1]?.[0] as SentMessage;

describe('confirm email follow-up template', () => {
  it('has the shared header, footer and its placeholders', () => {
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain('>2anki</td>');
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain(
      'Turn what you study into Anki flashcards.'
    );
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain('{{signInUrl}}');
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain('{{loginUrl}}');
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain('{{email}}');
  });

  it('warns about the password, other sessions and connected apps', () => {
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain(
      'signs you out everywhere else and disconnects apps connected to your 2anki account'
    );
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain('Forgot your password?');
  });

  it('says how long the link lasts and that it works once', () => {
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).toContain(
      'works once, for 7 days'
    );
  });

  it('promises no cancellation', () => {
    expect(CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE).not.toMatch(/cancel/i);
  });

  it('has its own delivery category', () => {
    expect(EMAIL_CATEGORIES.confirmEmailFollowUp).toBe(
      'confirm-email-follow-up'
    );
  });
});

describe('EmailService.sendConfirmEmailFollowUp', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('links the button to a sign-in link for the token, and reports it delivered', async () => {
    const delivered = await getDefaultEmailService().sendConfirmEmailFollowUp(
      'payer@x.test',
      'abc123'
    );

    expect(delivered).toBe(true);
    expect(lastMessage()).toMatchObject({
      to: 'payer@x.test',
      subject: CONFIRM_EMAIL_FOLLOW_UP_SUBJECT,
    });
    expect(lastMessage().html).toContain(
      'href="https://2anki.net/auth/magic?token=abc123&redirect=%2Fupload"'
    );
    expect(lastMessage().html).toContain('href="https://2anki.net/login"');
    expect(lastMessage().html).toContain('payer@x.test');
    expect(lastMessage().html).not.toContain('{{');
  });

  it('keeps the sign-in link in the plain text part', async () => {
    await getDefaultEmailService().sendConfirmEmailFollowUp(
      'payer@x.test',
      'abc123'
    );

    expect(lastMessage().text).toContain(
      'https://2anki.net/auth/magic?token=abc123&redirect=%2Fupload'
    );
  });
});
