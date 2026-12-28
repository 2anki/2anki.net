import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { getDefaultEmailService } from './EmailService';

describe('EmailService email-change mails', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
  }

  it('sends the confirmation to the new address with the confirm link', async () => {
    const service = getDefaultEmailService();

    await service.sendEmailChangeConfirmationEmail(
      'new@example.com',
      'https://2anki.net/account/email-change?token=abc'
    );

    const msg = lastMessage();
    expect(msg.to).toBe('new@example.com');
    expect(msg.subject).toBe('Confirm your new 2anki email');
    expect(msg.html).toContain(
      'https://2anki.net/account/email-change?token=abc'
    );
    expect(msg.text).toContain(
      'https://2anki.net/account/email-change?token=abc'
    );
  });

  it('sends the notice to the old address naming the new email', async () => {
    const service = getDefaultEmailService();

    await service.sendEmailChangeNotificationEmail(
      'old@example.com',
      'new@example.com'
    );

    const msg = lastMessage();
    expect(msg.to).toBe('old@example.com');
    expect(msg.subject).toBe('A change to your 2anki email was requested');
    expect(msg.html).toContain('new@example.com');
    expect(msg.text).toContain('new@example.com');
  });

  it('sends the account deletion code to the account address', async () => {
    const service = getDefaultEmailService();

    await service.sendAccountDeletionCodeEmail('owner@example.com', '042517');

    const msg = lastMessage();
    expect(msg.to).toBe('owner@example.com');
    expect(msg.subject).toBe('Your 2anki account deletion code');
    expect(msg.html).toContain('042517');
    expect(msg.text).toContain('042517');
    expect(msg.text).toContain('expires in 10 minutes');
  });

  it('tells the account address its account was deleted, with no code or link to act on', async () => {
    const service = getDefaultEmailService();

    await service.sendAccountDeletedNoticeEmail('owner@example.com', null);

    const msg = lastMessage();
    expect(msg.to).toBe('owner@example.com');
    expect(msg.subject).toBe('Your 2anki account was deleted');
    expect(msg.text).toContain('support@2anki.net');
    expect(msg.text).not.toMatch(/https?:\/\//);
    expect(msg.html.match(/href="[^"]*"/g)).toEqual([
      'href="https://2anki.net"',
    ]);
  });
});
