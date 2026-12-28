import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';

interface SentMessage {
  subject: string;
  html: string;
  text: string;
}

function lastMessage(): SentMessage {
  const calls = send.mock.calls;
  return calls[calls.length - 1][0] as SentMessage;
}

function serviceFor(language: string | null) {
  return new EmailService(
    'test-key',
    DEFAULT_SENDER,
    undefined,
    async () => language
  );
}

describe('account deletion code email', () => {
  beforeEach(() => {
    send.mockClear();
  });

  it('never tells the recipient to change a password they may not have', async () => {
    await serviceFor(null).sendAccountDeletionCodeEmail(
      'owner@example.com',
      '042517'
    );

    const msg = lastMessage();
    const ignoreLine =
      "Didn't ask for this? Without the code your account stays as it is. Someone may be signed in to it. Write to support@2anki.net.";
    expect(msg.text).toContain(ignoreLine);
    expect(msg.html).toContain(ignoreLine.replace("'", '&#39;'));
    expect(msg.text).not.toMatch(/password/i);
    expect(msg.html).not.toMatch(/password/i);
  });

  it('lists what deleting removes with a serial comma', async () => {
    await serviceFor(null).sendAccountDeletionCodeEmail(
      'owner@example.com',
      '042517'
    );

    expect(lastMessage().text).toContain('uploads, favorites, and settings');
    expect(lastMessage().html).toContain('uploads, favorites, and settings');
  });

  it('renders in German for a German account', async () => {
    await serviceFor('de').sendAccountDeletionCodeEmail(
      'owner@example.com',
      '042517'
    );

    const msg = lastMessage();
    expect(msg.subject).toBe('Dein Code zum Löschen deines 2anki-Kontos');
    expect(msg.html).toContain('<html lang="de">');
    expect(msg.html).toContain('042517');
    expect(msg.text).toContain('042517');
    expect(msg.text).toContain('läuft in 10 Minuten ab');
    expect(msg.text).toContain('Schreib an support@2anki.net.');
    expect(msg.html).toContain('Das 2anki-Team');
    expect(msg.html).not.toContain('{{');
    expect(msg.text).not.toMatch(/\bSie\b|\bIhr\b/);
  });

  it('escapes the code it puts in the markup', async () => {
    await serviceFor(null).sendAccountDeletionCodeEmail(
      'owner@example.com',
      '<b>1</b>'
    );

    expect(lastMessage().html).not.toContain('<b>1</b>');
  });
});

describe('account deleted notice email', () => {
  beforeEach(() => {
    send.mockClear();
  });

  it('lists what was removed with a serial comma', async () => {
    await serviceFor(null).sendAccountDeletedNoticeEmail(
      'owner@example.com',
      null
    );

    expect(lastMessage().text).toContain('uploads, favorites, and settings');
    expect(lastMessage().html).toContain('uploads, favorites, and settings');
  });

  it('renders in German for a German account', async () => {
    await serviceFor(null).sendAccountDeletedNoticeEmail(
      'owner@example.com',
      'de'
    );

    const msg = lastMessage();
    expect(msg.subject).toBe('Dein 2anki-Konto wurde gelöscht');
    expect(msg.html).toContain('<html lang="de">');
    expect(msg.text).toContain('Warst du das? Dann musst du nichts tun.');
    expect(msg.text).toContain('support@2anki.net');
    expect(msg.text).not.toMatch(/https?:\/\//);
    expect(msg.html).not.toContain('{{');
  });
});
