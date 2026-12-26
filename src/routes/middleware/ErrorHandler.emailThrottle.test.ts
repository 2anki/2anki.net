import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler from './ErrorHandler';
import {
  ERROR_EMAIL_HOURLY_CEILING,
  ERROR_EMAIL_WINDOW_MS,
} from '../../lib/debug/errorEmailThrottle';

const START = new Date('2026-12-26T10:00:00Z').getTime();
const ONE_HOUR_MS = 60 * 60 * 1000;

const res = () =>
  ({
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  }) as unknown as express.Response;

const optedInRequest = () =>
  ({
    body: { 'share-files-for-debugging': 'true' },
    path: '/api/upload/file',
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as express.Request;

const optedOutRequest = () =>
  ({
    body: {},
    path: '/api/upload/file',
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as express.Request;

async function raise(err: Error, request = optedInRequest()) {
  const response = res();
  await ErrorHandler(response, request, err);
  return response;
}

describe('ErrorHandler error email throttle', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sendMail.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    vi.stubEnv('NODE_ENV', 'production');
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('sends one email for 50 identical errors', async () => {
    for (let i = 0; i < 50; i++) {
      await raise(new Error('conversion broke'));
    }

    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('treats messages that differ only in numbers and ids as one signature', async () => {
    await raise(new Error('job 1234 failed for deck 9f86d081884c7d65'));
    await raise(new Error('job 5678 failed for deck 2c26b46b68ffc68f'));

    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('sends one email for each of two distinct errors', async () => {
    await raise(new Error('conversion broke'));
    await raise(new TypeError('conversion broke'));
    await raise(new Error('conversion broke'));
    await raise(new Error('disk full'));

    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it('sends the same error again once the window has passed', async () => {
    await raise(new Error('conversion broke'));
    vi.setSystemTime(START + ERROR_EMAIL_WINDOW_MS - 1);
    await raise(new Error('conversion broke'));
    expect(sendMail).toHaveBeenCalledTimes(1);

    vi.setSystemTime(START + ERROR_EMAIL_WINDOW_MS);
    await raise(new Error('conversion broke'));
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('stops at the hourly ceiling across distinct errors and resumes after an hour', async () => {
    for (let i = 0; i < ERROR_EMAIL_HOURLY_CEILING + 10; i++) {
      await raise(new Error(`failure in step ${'x'.repeat(i + 1)}`));
    }
    expect(sendMail).toHaveBeenCalledTimes(ERROR_EMAIL_HOURLY_CEILING);

    vi.setSystemTime(START + ONE_HOUR_MS);
    await raise(new Error('a fresh failure'));
    expect(sendMail).toHaveBeenCalledTimes(ERROR_EMAIL_HOURLY_CEILING + 1);
  });

  it('still logs and answers every error while the email is throttled', async () => {
    const responses: express.Response[] = [];
    for (let i = 0; i < 50; i++) {
      responses.push(await raise(new Error('conversion broke')));
    }

    expect(consoleError).toHaveBeenCalledTimes(50);
    for (const response of responses) {
      expect(response.json).toHaveBeenCalledWith({
        code: 'unknown',
        message: 'conversion broke',
      });
    }
  });

  it('does not spend the budget on errors whose uploader did not opt in', async () => {
    for (let i = 0; i < ERROR_EMAIL_HOURLY_CEILING + 5; i++) {
      await raise(new Error(`unshared failure ${i}x`), optedOutRequest());
    }
    await raise(new Error('conversion broke'));

    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
