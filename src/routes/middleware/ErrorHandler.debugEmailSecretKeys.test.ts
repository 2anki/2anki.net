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

const XSRF_SID_PWD_KEYS = [
  'xsrf',
  '_xsrf',
  'XSRF',
  'X-XSRF',
  'sid',
  'SID',
  'connect.sid',
  'session_sid',
  'sessionSid',
  'user_sid',
  'userSid',
  'x-sid',
  'pwd',
  'PWD',
  'user_pwd',
  'userPwd',
  'db.pwd',
  'user[sid]',
  'sid[]',
  'user[pwd]',
  'sid2',
  'sids',
  'userSIDs',
  'USERSID',
  'user_sid2',
  'pwd1',
  'PWDs',
  'pwdHint',
  'user[sid2]',
  'user[SIDs]',
  'user[pwd1]',
  'SIDHash',
  'SIDValue',
  'PWDHash',
  'userSId',
  'PWd',
  'sidToken',
  'pwdHash',
  'xsrfValue',
  'sessionIdHash',
  'sid2hash',
  '\uff33\uff29\uff24\uff28\uff41\uff53\uff48',
];

const SID_PWD_LOOKALIKE_KEYS = [
  'side',
  'inside',
  'sidebar',
  'Sidebar',
  'considerSide',
  'consider',
  'residence',
  'inside_page',
  'pwdx',
  'residual',
  'sides',
  'subsidy',
  'insider',
  'considered',
  'Considered',
  'INSIDE',
  'side2',
  '\uff53\uff49\uff44\uff45',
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

  it.each(XSRF_SID_PWD_KEYS)(
    'masks the %s value on the Body and Query lines',
    async (key) => {
      const value = 'fAkExSrFsIdPwD5t6u7v';

      await ErrorHandler(
        res(),
        req({ ...OPT_IN, deck: 'Biology', [key]: value }, { [key]: value }),
        new Error('conversion broke')
      );

      expect(sentText()).not.toContain(value);
      expect(lineStartingWith(sentText(), 'Body: ')).toBe(
        `Body: ${JSON.stringify({ ...OPT_IN, deck: 'Biology', [key]: '[redacted]' })}`
      );
      expect(lineStartingWith(sentText(), 'Query: ')).toBe(
        `Query: ${JSON.stringify({ [key]: '[redacted]' })}`
      );
    }
  );

  it.each(SID_PWD_LOOKALIKE_KEYS)(
    'keeps the %s value readable on the Body and Query lines',
    async (key) => {
      await ErrorHandler(
        res(),
        req({ ...OPT_IN, [key]: 'left' }, { [key]: 'left' }),
        new Error('conversion broke')
      );

      expect(lineStartingWith(sentText(), 'Body: ')).toBe(
        `Body: ${JSON.stringify({ ...OPT_IN, [key]: 'left' })}`
      );
      expect(lineStartingWith(sentText(), 'Query: ')).toBe(
        `Query: ${JSON.stringify({ [key]: 'left' })}`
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
