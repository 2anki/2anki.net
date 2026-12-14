import fs from 'fs';
import path from 'path';
import { vi } from 'vitest';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER, EMAIL_TEMPLATES_DIRECTORY } from './constants';

const WORDMARK =
  /<td class="email-header" style="[^"]*font-size: 24px; font-weight: 700; color: #1f2937;">2anki<\/td>/;
const OPEN_TRACKING_OFF = { openTracking: { enable: false } };

const templates = fs
  .readdirSync(EMAIL_TEMPLATES_DIRECTORY)
  .filter((name) => name.endsWith('.html'));

function readTemplate(name: string): string {
  return fs.readFileSync(path.join(EMAIL_TEMPLATES_DIRECTORY, name), 'utf8');
}

function imageSources(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*?\bsrc="([^"]*)"/g)].map(
    (match) => match[1]
  );
}

function lastMessage() {
  return send.mock.calls[send.mock.calls.length - 1][0];
}

describe('email header', () => {
  it.each(templates)('%s opens with the text wordmark', (name) => {
    expect(readTemplate(name)).toMatch(WORDMARK);
  });

  it.each(templates.filter((name) => name !== 're-engagement.html'))(
    '%s carries no image',
    (name) => {
      expect(imageSources(readTemplate(name))).toEqual([]);
    }
  );

  it('leaves the re-engagement email only its video thumbnail', () => {
    expect(imageSources(readTemplate('re-engagement.html'))).toEqual([
      'https://img.youtube.com/vi/UnTo_fN1jpc/maxresdefault.jpg',
    ]);
  });
});

describe('notifications to support', () => {
  const service = new EmailService('test-key', DEFAULT_SENDER);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the contact notification without an open-tracking image', async () => {
    await service.sendContactEmail(
      'Sample Person',
      'sample.person@example.com',
      'How do I export my deck?',
      []
    );

    expect(lastMessage()).toMatchObject({
      replyTo: 'sample.person@example.com',
      trackingSettings: OPEN_TRACKING_OFF,
    });
    expect(lastMessage().html).toBeUndefined();
  });

  it('sends the low rating notification without an open-tracking image', async () => {
    await service.sendLowRatingFeedbackEmail({
      rating: 2,
      page: '/upload',
      replyTo: 'sample.person@example.com',
      matchesAccount: false,
      accountEmailVerified: false,
    } as Parameters<EmailService['sendLowRatingFeedbackEmail']>[0]);

    expect(lastMessage()).toMatchObject({
      replyTo: 'sample.person@example.com',
      trackingSettings: OPEN_TRACKING_OFF,
    });
    expect(imageSources(lastMessage().html)).toEqual([]);
  });
});
