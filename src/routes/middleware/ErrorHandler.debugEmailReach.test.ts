import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import { shareErrorForDebugging } from './ErrorHandler';

const ONE_TIME_VALUE = 'fAkErEaChVaLuE4q5w6e7r';

const sentText = () => (sendMail.mock.calls[0][0] as { text: string }).text;

const bodyLine = (text: string) =>
  text.split('\n').find((line) => line.startsWith('Body: ')) ?? '';

describe('shareErrorForDebugging email reach', () => {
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

  it('masks a one-time value in a coded upload error, as UploadService reports it', async () => {
    const uploadRequest = {
      body: { 'share-files-for-debugging': 'true', code: ONE_TIME_VALUE },
      path: '/api/upload/file',
      method: 'POST',
      query: {},
      files: [],
    } as unknown as express.Request;

    await shareErrorForDebugging(
      uploadRequest,
      new Error('Conversion process crashed')
    );

    expect(sentText()).not.toContain(ONE_TIME_VALUE);
    expect(bodyLine(sentText())).toBe(
      'Body: {"share-files-for-debugging":"true","code":"[redacted]"}'
    );
  });

  it.each(['state', 'claim_uid'])(
    'masks the %s value in an MCP-shaped request with no path or query',
    async (key) => {
      const mcpRequest = {
        body: { 'share-files-for-debugging': 'true', [key]: ONE_TIME_VALUE },
      } as unknown as express.Request;

      await shareErrorForDebugging(mcpRequest, new Error('conversion broke'));

      expect(sentText()).not.toContain(ONE_TIME_VALUE);
      expect(bodyLine(sentText())).toBe(
        `Body: {"share-files-for-debugging":"true","${key}":"[redacted]"}`
      );
      expect(sentText()).toContain('\nQuery: undefined\n');
    }
  );

  it.each(['verifier', 'code_verifier', 'claim_uid'])(
    'masks the %s query value in the email',
    async (key) => {
      const request = {
        body: { 'share-files-for-debugging': 'true' },
        path: '/api/notion/connect',
        method: 'POST',
        query: { page: '2', [key]: ONE_TIME_VALUE },
        files: [],
      } as unknown as express.Request;

      await shareErrorForDebugging(request, new Error('connect broke'));

      expect(sentText()).not.toContain(ONE_TIME_VALUE);
      expect(sentText()).toContain(`Query: {"page":"2","${key}":"[redacted]"}`);
    }
  );
});
