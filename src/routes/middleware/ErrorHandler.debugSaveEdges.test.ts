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
import { preserveFilesForDebugging } from '../../lib/debug/preserveFilesForDebugging';
import { UploadedFile } from '../../lib/storage/types';

describe('debug copy edge cases', () => {
  let tmpRoot: string;

  beforeEach(() => {
    sendMail.mockClear();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-save-edges-'));
    vi.stubEnv('TMPDIR', tmpRoot);
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const debugBase = () => path.join(tmpRoot, 'debug');

  it('saves nothing to disk for an opted-in request with no uploaded files, as Notion, Auto Sync and MCP errors arrive', async () => {
    await shareErrorForDebugging(
      {
        body: {
          'share-files-for-debugging': 'true',
          code: 'fAkEnOfIlEs1a2b3c',
        },
        path: '/api/notion/convert',
        method: 'POST',
        query: {},
        files: [],
      } as unknown as express.Request,
      new Error('conversion broke')
    );

    expect(fs.existsSync(debugBase())).toBe(false);
  });

  it('still saves the error and the uploaded file when the body is undefined', () => {
    const uploadPath = path.join(tmpRoot, 'upload.pdf');
    fs.writeFileSync(uploadPath, '%PDF-1.4 edge');

    preserveFilesForDebugging(
      { body: undefined } as unknown as express.Request,
      [{ path: uploadPath, originalname: 'upload.pdf' } as UploadedFile],
      new Error('conversion broke')
    );

    const [saved] = fs.readdirSync(debugBase());
    const savedDir = path.join(debugBase(), saved);
    expect(fs.readdirSync(savedDir).sort()).toEqual([
      '0-upload.pdf',
      'error.txt',
      'request.json',
    ]);
    expect(fs.readFileSync(path.join(savedDir, '0-upload.pdf'), 'utf8')).toBe(
      '%PDF-1.4 edge'
    );
  });
});
