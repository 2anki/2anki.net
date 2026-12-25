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

const READER = 'reader@example.com';
const HOLDER = 'holder@example.com';

describe('ErrorHandler debug report email addresses', () => {
  const debugBase = path.join(os.tmpdir(), 'debug');
  let before: string[];
  let uploadDir: string;
  let request: express.Request;

  beforeEach(() => {
    sendMail.mockClear();
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.mkdirSync(debugBase, { recursive: true });
    before = fs.readdirSync(debugBase);
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-'));
    const uploadPath = path.join(uploadDir, 'notes.html');
    fs.writeFileSync(uploadPath, '<p>notes</p>');
    request = {
      body: { 'share-files-for-debugging': 'true', owner: HOLDER },
      path: '/api/upload/file',
      method: 'POST',
      query: {},
      files: [{ originalname: 'notes.html', path: uploadPath }],
    } as unknown as express.Request;
  });

  afterEach(() => {
    fs.rmSync(uploadDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const readDebugCopies = () => {
    const read = (name: string, file: string) => {
      const target = path.join(debugBase, name, file);
      return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    };
    const created = fs
      .readdirSync(debugBase)
      .filter((name) => !before.includes(name))
      .filter((name) => read(name, 'error.txt').includes('No account for'));
    const copies = created.map((name) => ({
      error: read(name, 'error.txt'),
      request: read(name, 'request.json'),
    }));
    created.forEach((name) =>
      fs.rmSync(path.join(debugBase, name), { recursive: true, force: true })
    );
    return copies;
  };

  it('masks both addresses in the email subject and text', async () => {
    await ErrorHandler(res(), request, new Error(`No account for ${READER}`));
    readDebugCopies();

    const message = sendMail.mock.calls[0][0] as {
      subject: string;
      text: string;
    };
    expect(message.subject).toContain('<email>');
    expect(message.text).toContain('<email>');
    const sent = `${message.subject}\n${message.text}`;
    expect(sent).not.toContain(READER);
    expect(sent).not.toContain(HOLDER);
  });

  it('masks both addresses in the saved error.txt and request.json', async () => {
    await ErrorHandler(res(), request, new Error(`No account for ${READER}`));

    const copies = readDebugCopies();
    expect(copies).toHaveLength(1);
    const [{ error, request: savedRequest }] = copies;
    expect(error).toContain('No account for');
    expect(savedRequest).toContain('share-files-for-debugging');
    const saved = `${error}\n${savedRequest}`;
    expect(saved).not.toContain(READER);
    expect(saved).not.toContain(HOLDER);
  });
});
