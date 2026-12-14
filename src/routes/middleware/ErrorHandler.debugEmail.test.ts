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

    const created = fs
      .readdirSync(debugBase)
      .filter((name) => !before.includes(name));
    const saved = created
      .map((name) =>
        fs.readFileSync(path.join(debugBase, name, 'error.txt'), 'utf8')
      )
      .join('\n');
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

  it('sends nothing without the debugging opt-in', async () => {
    await ErrorHandler(
      res(),
      req({ credential: 'pdf-secret' }),
      new Error('conversion broke')
    );

    expect(sendMail).not.toHaveBeenCalled();
  });
});
