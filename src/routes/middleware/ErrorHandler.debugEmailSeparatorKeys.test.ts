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

const OPT_IN = { 'share-files-for-debugging': 'true' };

const lineStartingWith = (text: string, prefix: string) =>
  text.split('\n').find((line) => line.startsWith(prefix)) ?? '';

const sentText = () => (sendMail.mock.calls[0][0] as { text: string }).text;

describe('ErrorHandler debug email keys split on spaces, colons and brackets', () => {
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

  it.each(['user sid', 'db:pwd', 'session id: sid', 'user[ pwd ]'])(
    'masks the %s value on the Body and Query lines',
    async (key) => {
      const value = 'fAkEsEpArAtOr1q2r3s';

      await ErrorHandler(
        res(),
        req({ ...OPT_IN, [key]: value }, { [key]: value }),
        new Error('conversion broke')
      );

      expect(sentText()).not.toContain(value);
      expect(lineStartingWith(sentText(), 'Body: ')).toBe(
        `Body: ${JSON.stringify({ ...OPT_IN, [key]: '[redacted]' })}`
      );
      expect(lineStartingWith(sentText(), 'Query: ')).toBe(
        `Query: ${JSON.stringify({ [key]: '[redacted]' })}`
      );
    }
  );

  it.each(['front side', 'side[0]', 'inside[page]', 'tab:inside'])(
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
});
