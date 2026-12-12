import { vi } from 'vitest';
import type { Knex } from 'knex';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../../lib/constants', async () => ({
  ...(await vi.importActual<typeof import('../../lib/constants')>(
    '../../lib/constants'
  )),
  OLD_UPLOAD_CLEANUP_HOUR_UTC: 5,
}));

vi.mock('../../lib/storage/jobs/helpers/runFileSystemCleanup', () => ({
  runFileSystemCleanup: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../lib/storage/jobs/helpers/deleteOldUploads', () => ({
  default: vi.fn().mockResolvedValue(undefined),
  MS_21: 21 * 60 * 1000,
}));

import { EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';
import {
  MS_1_HOUR,
  ScheduleCleanup,
} from '../../lib/storage/jobs/ScheduleCleanup';
import deleteOldUploads from '../../lib/storage/jobs/helpers/deleteOldUploads';

function lastMessage(): { html: string; text: string } {
  const calls = send.mock.calls;
  return calls[calls.length - 1][0] as { html: string; text: string };
}

describe('the deck-ready link email and the upload cleanup share one hour', () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('states the configured cleanup hour in the link email', async () => {
    await new EmailService('test-key', DEFAULT_SENDER).sendConversionLinkEmail(
      'a@example.com',
      'Anatomy',
      'https://2anki.net/api/download/u/key-1',
      2
    );

    const msg = lastMessage();
    expect(msg.html).toContain('05:00 UTC');
    expect(msg.text).toContain('05:00 UTC');
    expect(msg.html).not.toContain('24 hours');
  });

  it('runs the old-upload cleanup at the same configured hour', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 8, 28, 4, 30, 0)));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const timers = ScheduleCleanup({} as Knex);

    vi.advanceTimersByTime(MS_1_HOUR);

    expect(new Date().getUTCHours()).toBe(5);
    expect(deleteOldUploads).toHaveBeenCalledTimes(1);
    timers.forEach(clearInterval);
  });
});
