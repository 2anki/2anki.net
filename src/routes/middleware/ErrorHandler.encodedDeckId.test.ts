import { vi } from 'vitest';
import type express from 'express';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler from './ErrorHandler';

const DECK_ID = '3f6c2a9e-1b4d-4c8e-9a7f-5d2e8b1c0a46';

const res = () =>
  ({
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  }) as unknown as express.Response;

const req = (requestPath: string) =>
  ({
    body: { 'share-files-for-debugging': 'true' },
    path: requestPath,
    method: 'GET',
    query: {},
    files: [],
  }) as unknown as express.Request;

describe('ErrorHandler debug email with an encoded connector deck path', () => {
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

  it.each([
    ['once', '/login%2Fapi%2Fmcp%2Fdecks%2F'],
    ['twice', '/login%252Fapi%252Fmcp%252Fdecks%252F'],
    ['three times', '/login%25252Fapi%25252Fmcp%25252Fdecks%25252F'],
  ])(
    'redacts the deck id from a request path encoded %s',
    async (_depth, prefix) => {
      await ErrorHandler(res(), req(`${prefix}${DECK_ID}`), new Error('boom'));

      const message = sendMail.mock.calls[0][0] as { text: string };
      expect(message.text).toContain(`Request path: ${prefix}<redacted>`);
      expect(message.text).not.toContain(DECK_ID);
    }
  );
});
