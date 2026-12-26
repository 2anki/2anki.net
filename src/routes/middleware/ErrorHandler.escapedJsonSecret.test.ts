import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler from './ErrorHandler';

const LEAKED_VALUE = 'hunter2x';
const ESCAPED_JSON_MESSAGE = `{"error":"{\\"password\\":\\"${LEAKED_VALUE}\\"}"}`;

const res = () =>
  ({
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  }) as unknown as express.Response;

const req = (body: Record<string, unknown>) =>
  ({
    body,
    path: `/api/upload/file?state=%7B%22password%22%3A%20%22${LEAKED_VALUE}%22%7D`,
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as express.Request;

describe('ErrorHandler with a password in escaped JSON in the error message', () => {
  let logged: string[] = [];

  beforeEach(() => {
    logged = [];
    sendMail.mockClear();
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('masks the password in the pm2 error line', async () => {
    await ErrorHandler(res(), req({}), new Error(ESCAPED_JSON_MESSAGE));

    const output = logged.join('\n');
    expect(output).toContain('<redacted>');
    expect(output).not.toContain(LEAKED_VALUE);
  });

  it('masks the password in the opted-in debug email subject, stack and path', async () => {
    await ErrorHandler(
      res(),
      req({ 'share-files-for-debugging': 'true' }),
      new Error(ESCAPED_JSON_MESSAGE)
    );

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    expect(message.subject).toContain('<redacted>');
    expect(message.subject).not.toContain(LEAKED_VALUE);
    expect(message.text).toContain('Request path: /api/upload/file?state=');
    expect(message.text).not.toContain(LEAKED_VALUE);
  });
});
