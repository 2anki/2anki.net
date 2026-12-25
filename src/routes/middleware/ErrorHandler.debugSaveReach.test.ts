import { vi } from 'vitest';
import type express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import { shareErrorForDebugging } from './ErrorHandler';

const ONE_TIME_VALUE = 'fAkEsAvEdVaLuE8h7g6f5d';

describe('shareErrorForDebugging saved request reach', () => {
  let tmpRoot: string;
  let uploadPath: string;

  beforeEach(() => {
    sendMail.mockClear();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-save-reach-'));
    vi.stubEnv('TMPDIR', tmpRoot);
    vi.stubEnv('NODE_ENV', 'production');
    uploadPath = path.join(tmpRoot, 'upload.pdf');
    fs.writeFileSync(uploadPath, '%PDF-1.4 reach');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const uploadRequest = (body: Record<string, unknown>) =>
    ({
      body,
      path: '/api/upload/file',
      method: 'POST',
      query: {},
      files: [{ path: uploadPath, originalname: 'upload.pdf' }],
    }) as unknown as express.Request;

  const debugBase = () => path.join(tmpRoot, 'debug');

  it('masks one-time values in the saved request for a coded upload error, as UploadService reports it', async () => {
    await shareErrorForDebugging(
      uploadRequest({
        'share-files-for-debugging': 'true',
        deck: 'Biology',
        code: ONE_TIME_VALUE,
      }),
      new Error('Conversion process crashed')
    );

    const [saved] = fs.readdirSync(debugBase());
    const requestJson = fs.readFileSync(
      path.join(debugBase(), saved, 'request.json'),
      'utf8'
    );
    expect(requestJson).not.toContain(ONE_TIME_VALUE);
    expect(JSON.parse(requestJson)).toEqual({
      'share-files-for-debugging': 'true',
      deck: 'Biology',
      code: '[redacted]',
    });
  });

  it('saves nothing to disk without the debugging opt-in', async () => {
    await shareErrorForDebugging(
      uploadRequest({ deck: 'Biology', code: ONE_TIME_VALUE }),
      new Error('conversion broke')
    );

    expect(fs.existsSync(debugBase())).toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
