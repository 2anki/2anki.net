import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler from './ErrorHandler';

const res = () =>
  ({
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  }) as unknown as express.Response;

const req = (body: Record<string, unknown>, query: Record<string, unknown>) =>
  ({
    body,
    path: '/api/upload/file',
    method: 'POST',
    query,
    files: [],
  }) as unknown as express.Request;

const SESSION_AND_API_KEYS = [
  'jws',
  'csrf',
  'cookie',
  'jwt',
  'authorization',
  'session',
  'refresh_token',
  'access_token',
  'api_key',
  'apikey',
  'client_secret',
  'JWS',
  'X-CSRF-Token',
  'Cookie',
  'JWT',
  'Authorization',
  'apiKey',
  'clientSecret',
];

const OPT_IN = { 'share-files-for-debugging': 'true' };

const lineStartingWith = (text: string, prefix: string) =>
  text.split('\n').find((line) => line.startsWith(prefix)) ?? '';

const sentText = () => (sendMail.mock.calls[0][0] as { text: string }).text;

describe('ErrorHandler debug email session and API keys', () => {
  beforeEach(() => {
    sendMail.mockClear();
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(SESSION_AND_API_KEYS)(
    'masks the %s value on the Body line',
    async (key) => {
      const value = 'fAkEsEsSiOnBoDy3k4l5m6';

      await ErrorHandler(
        res(),
        req({ ...OPT_IN, deck: 'Biology', [key]: value }, {}),
        new Error('conversion broke')
      );

      expect(sentText()).not.toContain(value);
      expect(lineStartingWith(sentText(), 'Body: ')).toBe(
        `Body: ${JSON.stringify({ ...OPT_IN, deck: 'Biology', [key]: '[redacted]' })}`
      );
    }
  );

  it.each(SESSION_AND_API_KEYS)(
    'masks the %s value on the Query line',
    async (key) => {
      const value = 'fAkEsEsSiOnQuErY7n8o9p';

      await ErrorHandler(
        res(),
        req(OPT_IN, { page: '2', [key]: value }),
        new Error('conversion broke')
      );

      expect(sentText()).not.toContain(value);
      expect(lineStartingWith(sentText(), 'Query: ')).toBe(
        `Query: ${JSON.stringify({ page: '2', [key]: '[redacted]' })}`
      );
    }
  );

  it('masks a key that only contains cookie, as cookieConsent, by design', async () => {
    await ErrorHandler(
      res(),
      req({ ...OPT_IN, cookieConsent: 'accepted', deck: 'Biology' }, {}),
      new Error('conversion broke')
    );

    expect(lineStartingWith(sentText(), 'Body: ')).toBe(
      `Body: ${JSON.stringify({ ...OPT_IN, cookieConsent: '[redacted]', deck: 'Biology' })}`
    );
  });

  it('keeps ordinary keys next to a masked cookie readable', async () => {
    await ErrorHandler(
      res(),
      req(
        { ...OPT_IN, cookie: 'fAkEcOoKiE1a2b', deck_name: 'Biology' },
        { lang: 'de', source: 'upload' }
      ),
      new Error('conversion broke')
    );

    expect(lineStartingWith(sentText(), 'Body: ')).toBe(
      `Body: ${JSON.stringify({ ...OPT_IN, cookie: '[redacted]', deck_name: 'Biology' })}`
    );
    expect(lineStartingWith(sentText(), 'Query: ')).toBe(
      'Query: {"lang":"de","source":"upload"}'
    );
  });
});
