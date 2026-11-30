import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService, renderAiGiftReminderEmail } from './EmailService';
import { DEFAULT_SENDER, EMAIL_CATEGORIES } from './constants';
import { AI_GIFT_CREDITS_EXPIRE_BY } from '../../lib/claude/aiCredits/gift/giftTerms';

interface SentMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  categories: string[];
}

const DASH_OR_ELLIPSIS = /[‐-―…]| - |\.\.\./;

function serviceFor(language: string | null) {
  return new EmailService(
    'test-key',
    DEFAULT_SENDER,
    undefined,
    async () => language
  );
}

function lastMessage(): SentMessage {
  const calls = send.mock.calls;
  return calls[calls.length - 1][0] as SentMessage;
}

describe('AI gift reminder email', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('writes to an English account in English, naming the balance and the gift end', async () => {
    await serviceFor('en').sendAiGiftReminderEmail(
      'learner@example.com',
      'tok-gift',
      100,
      AI_GIFT_CREDITS_EXPIRE_BY
    );

    const msg = lastMessage();
    expect(msg.subject).toBe('Your 100 free AI credits end on 4 December');
    expect(msg.text).toBe(
      [
        'You still have 100 free AI credits on 2anki. They end on 4 December 2026 at 22:00 UTC.',
        'Upload notes, a PDF, or slides, and Claude writes the flashcards.',
        'Upload a file: https://2anki.net/r/email?t=tok-gift&c=ai_gift_reminder&to=/upload',
        'Questions? Reply to this email.',
        'The 2anki Team',
        "Don't want emails like this? Unsubscribe: https://2anki.net/unsubscribe?uid=tok-gift",
      ].join('\n\n')
    );
    expect(msg.html).toContain('<html lang="en">');
    expect(msg.categories).toEqual([EMAIL_CATEGORIES.aiGiftReminder]);
  });

  it('links once to the upload page through the tracked redirect, plus the unsubscribe link', async () => {
    await serviceFor(null).sendAiGiftReminderEmail(
      'learner@example.com',
      'tok-gift',
      100,
      AI_GIFT_CREDITS_EXPIRE_BY
    );

    const msg = lastMessage();
    const hrefs = Array.from(msg.html.matchAll(/href="([^"]+)"/g), (m) => m[1]);
    expect(hrefs).toEqual([
      'https://2anki.net/r/email?t=tok-gift&c=ai_gift_reminder&to=/upload',
      'https://2anki.net',
      'https://2anki.net/unsubscribe?uid=tok-gift',
    ]);
    expect(msg.html).not.toContain('{{');
  });

  it("uses the grant's own end when it comes before the gift's", async () => {
    await serviceFor(null).sendAiGiftReminderEmail(
      'learner@example.com',
      'tok-gift',
      62,
      new Date('2026-12-03T09:15:00.000Z')
    );

    const msg = lastMessage();
    expect(msg.subject).toBe('Your 62 free AI credits end on 3 December');
    expect(msg.text).toContain(
      'You still have 62 free AI credits on 2anki. They end on 3 December 2026 at 09:15 UTC.'
    );
  });

  it('writes to a German account in German', async () => {
    await serviceFor('de').sendAiGiftReminderEmail(
      'lerner@example.com',
      'tok-gift',
      100,
      AI_GIFT_CREDITS_EXPIRE_BY
    );

    const msg = lastMessage();
    expect(msg.subject).toBe(
      'Deine 100 kostenlosen KI-Credits enden am 4. Dezember'
    );
    expect(msg.text).toContain(
      'Du hast noch 100 kostenlose KI-Credits bei 2anki. Sie enden am 4. Dezember 2026 um 22:00 UTC.'
    );
    expect(msg.text).toContain(
      'Datei hochladen: https://2anki.net/r/email?t=tok-gift&c=ai_gift_reminder&to=/upload'
    );
    expect(msg.text).toContain(
      'Keine E-Mails wie diese? Abmelden: https://2anki.net/unsubscribe?uid=tok-gift'
    );
    expect(msg.html).toContain('<html lang="de">');
  });

  it.each([null, 'de'])(
    'has no dash or ellipsis anywhere in the %s rendering',
    (language) => {
      const rendered = renderAiGiftReminderEmail({
        language,
        token: 'tok',
        credits: 100,
        endsAt: AI_GIFT_CREDITS_EXPIRE_BY,
      });

      expect(rendered.subject).not.toMatch(DASH_OR_ELLIPSIS);
      expect(rendered.text).not.toMatch(DASH_OR_ELLIPSIS);
      expect(rendered.html).not.toMatch(/[–—…]/);
    }
  );

  it('renders the preview in the ops account language and sends nothing', async () => {
    const preview = await serviceFor('de').previewAiGiftReminderEmail(
      'ops@example.com',
      100,
      AI_GIFT_CREDITS_EXPIRE_BY
    );

    expect(preview.subject).toBe(
      'Deine 100 kostenlosen KI-Credits enden am 4. Dezember'
    );
    expect(send).not.toHaveBeenCalled();
  });
});
