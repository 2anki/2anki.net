import { vi } from 'vitest';
import type express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import ErrorHandler from './ErrorHandler';
import { nestedDivs } from '../../test/fakes/nestedHtml';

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
    path: '/api/upload/retry-with-credential',
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as express.Request;

describe('ErrorHandler debug email', () => {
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

  it('keeps the PDF password out of the email', async () => {
    await ErrorHandler(
      res(),
      req({
        'share-files-for-debugging': 'true',
        credential: 'pdf-secret',
        deck: 'Biology',
      }),
      new Error('conversion broke')
    );

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain('pdf-secret');
    expect(message.text).toContain('Biology');
  });

  it('still sends the email when the message holds HTML nested too deeply', async () => {
    await ErrorHandler(
      res(),
      req({ 'share-files-for-debugging': 'true' }),
      new Error(`conversion broke ${nestedDivs(5_000)}`)
    );

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].subject).toContain('conversion broke');
  });

  it('keeps a secret in the query out of the email', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, { query: { token: 'query-secret' } });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain('query-secret');
  });

  it('redacts a request with no path or query, as an MCP conversion builds', async () => {
    await ErrorHandler(
      res(),
      {
        body: {
          'share-files-for-debugging': 'true',
          credential: 'stored-opt-in-secret',
        },
      } as unknown as express.Request,
      new Error('conversion broke')
    );

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain('stored-opt-in-secret');
    expect(message.text).toContain('\nQuery: undefined\n');
  });

  it('keeps the query and its bound values out of a database fault email', async () => {
    await ErrorHandler(
      res(),
      req({ 'share-files-for-debugging': 'true' }),
      Object.assign(
        new Error(
          `select * from "users" where "email" = 'reader@example.com' - write ECONNRESET`
        ),
        { code: 'ECONNRESET', errno: -104 }
      )
    );

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    expect(message.subject).toContain('write ECONNRESET');
    expect(message.text).toContain('write ECONNRESET');
    expect(`${message.subject}\n${message.text}`).not.toContain(
      'reader@example.com'
    );
  });

  it('keeps the query, its bound values and the pg detail out of the preserved error.txt', async () => {
    const debugBase = path.join(os.tmpdir(), 'debug');
    fs.mkdirSync(debugBase, { recursive: true });
    const before = fs.readdirSync(debugBase);
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-'));
    const uploadPath = path.join(uploadDir, 'notes.html');
    fs.writeFileSync(uploadPath, '<p>notes</p>');
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      files: [{ originalname: 'notes.html', path: uploadPath }],
    });

    await ErrorHandler(
      res(),
      request,
      Object.assign(
        new Error(
          `select * from "users" where "name" = 'x\n    at home reader@example.com' - write ECONNRESET`
        ),
        {
          code: 'ECONNRESET',
          errno: -104,
          detail: 'Key (email)=(holder@example.com) already exists.',
        }
      )
    );

    const readErrorFile = (name: string) => {
      const file = path.join(debugBase, name, 'error.txt');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    const created = fs
      .readdirSync(debugBase)
      .filter((name) => !before.includes(name))
      .filter((name) => readErrorFile(name).includes('write ECONNRESET'));
    const saved = created.map(readErrorFile).join('\n');
    created.forEach((name) =>
      fs.rmSync(path.join(debugBase, name), { recursive: true, force: true })
    );
    fs.rmSync(uploadDir, { recursive: true, force: true });
    expect(created).toHaveLength(1);
    expect(saved).toContain('write ECONNRESET');
    expect(saved).not.toContain('select');
    expect(saved).not.toContain('reader@example.com');
    expect(saved).not.toContain('holder@example.com');
  });

  it('redacts a connector deck id in the request path', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, { path: '/api/mcp/decks/deck-secret-123' });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).toContain('Request path: /api/mcp/decks/<redacted>');
    expect(message.text).not.toContain('deck-secret-123');
  });

  it('keeps a one-time token in the request path and the stack out of the email', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, { path: `/api/users/magic/${token}` });
    const error = new Error(`Lookup failed for /users/r/${token}`);
    error.stack = `Error: Lookup failed for /users/r/${token}\n    at lookup (/srv/app.js:1:1)\n    from https://2anki.net/api/users/verify/${token}?t=${token}`;

    await ErrorHandler(res(), request, error);

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    expect(`${message.subject}\n${message.text}`).not.toContain(token);
    expect(message.text).toContain('Request path: /api/users/magic/<redacted>');
    expect(message.text).toContain('Lookup failed for /users/r/<redacted>');
    expect(message.subject).toContain('Lookup failed for /users/r/<redacted>');
  });

  it('keeps a Notion connect secret and a Stripe id out of the email', async () => {
    const challenge = 'fAkEcHaLlEnGe9x8y7z6';
    const nativeState = 'fAkEnAtIvEsTaTe5w4v3';
    const stripeId = 'cus_FaKe0123456789';
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      path: `/api/notion/get-notion-link?challenge=${challenge}`,
    });
    const error = new Error(`Checkout failed for ${stripeId}`);
    error.stack = `Error: Checkout failed for ${stripeId}\n    at callback (/srv/app.js:1:1)\n    from https://2anki.net/api/notion/connect?code=x&state=native:${nativeState}`;

    await ErrorHandler(res(), request, error);

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    const sent = `${message.subject}\n${message.text}`;
    expect(sent).not.toContain(challenge);
    expect(sent).not.toContain(nativeState);
    expect(sent).not.toContain(stripeId);
    expect(message.subject).toBe(
      '[ERROR] [2anki.net] - Checkout failed for <stripe_id>'
    );
    expect(message.text).toContain(
      'Request path: /api/notion/get-notion-link?challenge=<redacted>'
    );
    expect(message.text).toContain('state=native:<redacted>');
  });

  it('keeps an ordinary request path and stack readable in the email', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, { path: '/api/upload/file' });
    const error = new Error('conversion broke at /api/upload/file');

    await ErrorHandler(res(), request, error);

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    expect(message.text).toContain('Request path: /api/upload/file');
    expect(message.text).toContain(
      'Error: conversion broke at /api/upload/file'
    );
    expect(message.subject).toBe(
      '[ERROR] [2anki.net] - conversion broke at /api/upload/file'
    );
  });

  const queryLine = (text: string) =>
    text.split('\n').find((line) => line.startsWith('Query: ')) ?? '';

  it.each([
    'challenge',
    'state',
    'code',
    't',
    'uid',
    'token',
    'Challenge',
    'STATE',
    'Code',
    'T',
    'UID',
  ])('masks the %s query value in the email', async (key) => {
    const value = 'fAkEqUeRyVaLuE7h6g5f4e3d';
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, { query: { page: '2', [key]: value } });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain(value);
    expect(queryLine(message.text)).toBe(
      `Query: ${JSON.stringify({ page: '2', [key]: '[redacted]' })}`
    );
  });

  it('masks every value of a repeated secret query key', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      query: { code: ['fAkEfIrStCoDe1a2b', 'fAkEsEcOnDcOdE3c4d'] },
    });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain('fAkEfIrStCoDe1a2b');
    expect(message.text).not.toContain('fAkEsEcOnDcOdE3c4d');
    expect(queryLine(message.text)).toBe('Query: {"code":"[redacted]"}');
  });

  it('masks a one-time token inside a return address in the query', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      query: { redirect: `/users/r/${token}`, to: `/login?t=${token}` },
    });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain(token);
    expect(queryLine(message.text)).toBe(
      'Query: {"redirect":"/users/r/<redacted>","to":"/login?t=<redacted>"}'
    );
  });

  it('masks a secret query value nested by bracket params and a handoff', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      query: {
        page: '2',
        filter: { Code: 'fAkEnEsTeDqUeRy1q2r', lang: 'de' },
        handoff: 'fAkEhAnDoFfQuErY3s4t',
      },
    });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(queryLine(message.text)).toBe(
      'Query: {"page":"2","filter":{"Code":"[redacted]","lang":"de"},"handoff":"[redacted]"}'
    );
  });

  it('keeps ordinary query params readable in the email', async () => {
    const request = req({ 'share-files-for-debugging': 'true' });
    Object.assign(request, {
      query: { page: '3', lang: 'de', source: 'upload' },
    });

    await ErrorHandler(res(), request, new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(queryLine(message.text)).toBe(
      'Query: {"page":"3","lang":"de","source":"upload"}'
    );
  });

  const bodyLine = (text: string) =>
    text.split('\n').find((line) => line.startsWith('Body: ')) ?? '';

  const SECRET_BODY_KEYS = [
    'code',
    'state',
    'handoff',
    'verifier',
    'code_verifier',
    'challenge',
    't',
    'uid',
    'claim_uid',
    'password',
    'token',
    'secret',
    'Code',
    'STATE',
    'Handoff',
    'VERIFIER',
    'Code_Verifier',
    'Claim_UID',
  ];

  it.each(SECRET_BODY_KEYS)(
    'masks the %s body value in the email',
    async (key) => {
      const value = 'fAkEbOdYvAlUe9j8k7l6m5';

      await ErrorHandler(
        res(),
        req({
          'share-files-for-debugging': 'true',
          deck: 'Biology',
          [key]: value,
        }),
        new Error('conversion broke')
      );

      const message = sendMail.mock.calls[0][0] as { text: string };
      expect(message.text).not.toContain(value);
      expect(bodyLine(message.text)).toBe(
        `Body: ${JSON.stringify({
          'share-files-for-debugging': 'true',
          deck: 'Biology',
          [key]: '[redacted]',
        })}`
      );
    }
  );

  it.each(SECRET_BODY_KEYS)(
    'masks the %s body value nested in an object and an array',
    async (key) => {
      const value = 'fAkEnEsTeDvAlUe4n3o2p1';

      await ErrorHandler(
        res(),
        req({
          'share-files-for-debugging': 'true',
          grant: { app: { [key]: value, deck: 'Biology' } },
          items: [{ [key]: value, page: 2 }],
        }),
        new Error('conversion broke')
      );

      const message = sendMail.mock.calls[0][0] as { text: string };
      expect(message.text).not.toContain(value);
      expect(bodyLine(message.text)).toBe(
        `Body: ${JSON.stringify({
          'share-files-for-debugging': 'true',
          grant: { app: { [key]: '[redacted]', deck: 'Biology' } },
          items: [{ [key]: '[redacted]', page: 2 }],
        })}`
      );
    }
  );

  it('masks a one-time token inside a return address in the body', async () => {
    const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

    await ErrorHandler(
      res(),
      req({
        'share-files-for-debugging': 'true',
        redirect: `/users/r/${token}`,
        to: `/login?t=${token}`,
      }),
      new Error('conversion broke')
    );

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain(token);
    expect(bodyLine(message.text)).toBe(
      'Body: {"share-files-for-debugging":"true","redirect":"/users/r/<redacted>","to":"/login?t=<redacted>"}'
    );
  });

  it('masks a credential URL in a nested body string', async () => {
    const token = 'fAkE9tOkEn8zY7xW6vU5tS4rQ3pO2nM1lK0jI9hG';

    await ErrorHandler(
      res(),
      req({
        'share-files-for-debugging': 'true',
        source: {
          pages: [
            {
              url: `https://2anki.net/api/users/verify/${token}?uid=${token}`,
              title: 'Week 1',
            },
          ],
        },
      }),
      new Error('conversion broke')
    );

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(message.text).not.toContain(token);
    expect(bodyLine(message.text)).toBe(
      'Body: {"share-files-for-debugging":"true","source":{"pages":[{"url":"https://2anki.net/api/users/verify/<redacted>?uid=<redacted>","title":"Week 1"}]}}'
    );
  });

  it('keeps ordinary body keys readable in the email', async () => {
    const body = {
      'share-files-for-debugging': 'true',
      deck_name: 'Biology',
      source: 'upload',
      settings: { 'cloze-model-name': 'Cloze', tags: ['cell', 'dna'] },
      pages: [{ title: 'Week 1', count: 3 }],
    };

    await ErrorHandler(res(), req(body), new Error('conversion broke'));

    const message = sendMail.mock.calls[0][0] as { text: string };
    expect(bodyLine(message.text)).toBe(`Body: ${JSON.stringify(body)}`);
  });

  it('sends nothing without the debugging opt-in', async () => {
    await ErrorHandler(
      res(),
      req({ credential: 'pdf-secret' }),
      new Error('conversion broke')
    );

    expect(sendMail).not.toHaveBeenCalled();
  });
});
