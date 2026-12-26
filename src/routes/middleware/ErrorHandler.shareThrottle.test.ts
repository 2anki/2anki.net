import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler, { shareErrorForDebugging } from './ErrorHandler';
import { ERROR_EMAIL_HOURLY_CEILING } from '../../lib/debug/errorEmailThrottle';

const START = new Date('2026-12-26T10:00:00Z').getTime();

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

describe('shareErrorForDebugging error email throttle', () => {
  beforeEach(() => {
    sendMail.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('holds back a repeated crash reported through shareErrorForDebugging', async () => {
    await shareErrorForDebugging(
      optedInRequest(),
      new Error('Conversion process crashed')
    );
    await shareErrorForDebugging(
      optedInRequest(),
      new Error('Conversion process crashed')
    );

    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('shares one hourly budget between ErrorHandler and shareErrorForDebugging', async () => {
    for (let i = 0; i < ERROR_EMAIL_HOURLY_CEILING; i++) {
      await shareErrorForDebugging(
        optedInRequest(),
        new Error(`crash in stage ${'y'.repeat(i + 1)}`)
      );
    }
    expect(sendMail).toHaveBeenCalledTimes(ERROR_EMAIL_HOURLY_CEILING);

    await ErrorHandler(res(), optedInRequest(), new Error('a new route error'));

    expect(sendMail).toHaveBeenCalledTimes(ERROR_EMAIL_HOURLY_CEILING);
  });
});
