import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService } from './EmailService';
import { sendMail } from './sendMail';

function service() {
  return new EmailService('test-key', '2anki.net <info@2anki.net>');
}

function lastMessage() {
  return send.mock.calls[send.mock.calls.length - 1][0] as {
    subject: string;
    replyTo?: string;
  };
}

async function submitContactForm(name: string, email: unknown) {
  await service().sendContactEmail(name, email as string, 'Hello there', []);
  return lastMessage();
}

beforeEach(() => {
  send.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('contact form headers', () => {
  it.each([
    ['ASCII', 'Ada Lovelace', 'ada@example.com'],
    ['non-Latin', 'Анна 李雷 ليلى', 'анна@пример.рф'],
  ])('keeps a %s name and address as typed', async (_kind, name, email) => {
    const message = await submitContactForm(name, email);

    expect(message.subject).toBe(
      `Contact form submission on behalf of ${name} <${email}>`
    );
    expect(message.replyTo).toBe(email);
  });

  it('flattens line breaks in the name so it stays in the subject', async () => {
    const message = await submitContactForm(
      'Ada\r\nBcc: victim@example.com',
      'ada@example.com'
    );

    expect(message.subject).toBe(
      'Contact form submission on behalf of Ada Bcc: victim@example.com <ada@example.com>'
    );
  });

  it.each([
    ['two addresses', 'ada@example.com, eve@example.com'],
    ['a display name wrapper', 'Support <eve@example.com>'],
    ['a line break', 'ada@example.com\r\nBcc: eve@example.com'],
    ['no address', 'not an address'],
    ['a repeated form field', ['ada@example.com', 'eve@example.com']],
  ])(
    'sends without a reply-to when the address is %s',
    async (_kind, email) => {
      const message = await submitContactForm('Ada', email);

      expect(message).not.toHaveProperty('replyTo');
      expect(message.subject).not.toMatch(/[\r\n]/);
    }
  );

  it('trims spaces around a typed address', async () => {
    const message = await submitContactForm('Ada', '  ada@example.com ');

    expect(message.replyTo).toBe('ada@example.com');
  });
});

describe('low rating feedback headers', () => {
  it('keeps the typed address as reply-to, case included', async () => {
    await service().sendLowRatingFeedbackEmail({
      rating: 1,
      comment: 'Broken',
      page: '/upload',
      replyTo: 'OWNER@example.com',
      matchesAccount: false,
      accountEmailVerified: false,
      userId: null,
      latestJobId: null,
      latestJobStatus: null,
      latestUploadId: null,
      latestUploadAt: null,
      plan: null,
    });

    expect(lastMessage()).toMatchObject({
      replyTo: 'OWNER@example.com',
      subject: 'Your 1/5 rating on 2anki',
    });
  });
});

describe('sendMail header values', () => {
  it('passes a fixed support reply-to and a localized subject through', async () => {
    await sendMail({
      to: 'reader@example.com',
      from: '2anki.net <info@2anki.net>',
      replyTo: 'support@2anki.net',
      subject: 'Dein Deck „Biologie“ ist fertig, 12 Karten',
      text: 't',
    });

    expect(lastMessage()).toMatchObject({
      replyTo: 'support@2anki.net',
      subject: 'Dein Deck „Biologie“ ist fertig, 12 Karten',
    });
  });

  it('logs the category when it drops a reply-to', async () => {
    await sendMail({
      to: 'support@2anki.net',
      from: '2anki.net <info@2anki.net>',
      replyTo: 'a@example.com, b@example.com',
      subject: 's',
      text: 't',
      categories: ['contact_form'],
    });

    expect(console.warn).toHaveBeenCalledWith('email.send.reply_to_dropped', {
      categories: ['contact_form'],
    });
  });
});
