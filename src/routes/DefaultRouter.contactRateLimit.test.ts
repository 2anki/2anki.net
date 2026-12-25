import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockSendContactEmail = vi.fn().mockResolvedValue({ didSend: true });
const mockSendContactConfirmationEmail = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: () => ({
    sendContactEmail: mockSendContactEmail,
    sendContactConfirmationEmail: mockSendContactConfirmationEmail,
  }),
}));

vi.mock('../data_layer', () => ({
  getDatabase: () => (table: string) => {
    if (table !== 'feedback') throw new Error(`unexpected table ${table}`);
    return {
      insert: () => ({ returning: async () => [{ id: 1 }] }),
      whereRaw: () => ({
        where: () => ({ count: async () => [{ count: 1 }] }),
      }),
    };
  },
}));

import DefaultRouter from './DefaultRouter';
import { CONTACT_SUBMISSIONS_PER_IP_PER_HOUR } from '../controllers/IndexController/IndexController';

const noSessions = () => ({
  getUserFrom: async () => null,
  getSessionExpiry: async () => null,
});

async function buildServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(DefaultRouter(noSessions));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

function submit(url: string, forwardedFor: string) {
  const form = new FormData();
  form.append('name', 'A');
  form.append('email', 'someone@example.com');
  form.append('message', 'My deck came back empty after converting a page.');
  return fetch(`${url}/api/contact-us`, {
    method: 'POST',
    body: form,
    headers: { 'X-Forwarded-For': forwardedFor },
  });
}

describe('POST /api/contact-us rate limit', () => {
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ server, url } = await buildServer());
  });

  afterEach(() => server.close());

  it('refuses the submission after the hourly cap from one address and sends no email for it', async () => {
    for (let i = 0; i < CONTACT_SUBMISSIONS_PER_IP_PER_HOUR; i++) {
      expect((await submit(url, '203.0.113.7')).status).toBe(200);
    }
    const sentBefore = mockSendContactEmail.mock.calls.length;

    const refused = await submit(url, '203.0.113.7');

    expect(refused.status).toBe(429);
    expect(mockSendContactEmail.mock.calls.length).toBe(sentBefore);
  });

  it('keeps a separate budget for another address', async () => {
    for (let i = 0; i <= CONTACT_SUBMISSIONS_PER_IP_PER_HOUR; i++) {
      await submit(url, '203.0.113.7');
    }

    expect((await submit(url, '198.51.100.4')).status).toBe(200);
  });

  it('does not reset the budget when the caller prepends its own forwarded hop', async () => {
    for (let i = 0; i < CONTACT_SUBMISSIONS_PER_IP_PER_HOUR; i++) {
      await submit(url, `10.0.0.${i}, 203.0.113.7`);
    }

    expect((await submit(url, '10.9.9.9, 203.0.113.7')).status).toBe(429);
  });
});
