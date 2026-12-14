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

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const patched = { ...actual, writeFileSync: vi.fn(), mkdirSync: vi.fn() };
  return { ...patched, default: patched };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER, EMAIL_TEMPLATES_DIRECTORY } from './constants';

const DARK_MODE_WORDMARK = /\.email-header\s*\{\s*color:\s*#f9fafb !important/;

const templates = fs
  .readdirSync(EMAIL_TEMPLATES_DIRECTORY)
  .filter((name) => name.endsWith('.html'));

describe('wordmark in dark-mode mail clients', () => {
  it.each(templates)('%s lightens the wordmark in dark mode', (name) => {
    const html = fs.readFileSync(
      path.join(EMAIL_TEMPLATES_DIRECTORY, name),
      'utf8'
    );
    expect(html).toMatch(DARK_MODE_WORDMARK);
  });
});

describe('wordmark in text-only mail clients', () => {
  it('opens the plain-text part of an HTML-derived email with the name', async () => {
    const service = new EmailService('test-key', DEFAULT_SENDER);

    await service.sendSubscriptionCancelledEmail(
      'a@example.com',
      'Sam',
      `sub_wordmark_${crypto.randomUUID()}`
    );

    const text: string = send.mock.calls[send.mock.calls.length - 1][0].text;
    const firstLine = text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '');
    expect(firstLine).toBe('2anki');
  });
});
