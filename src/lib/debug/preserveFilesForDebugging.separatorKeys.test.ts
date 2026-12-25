import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';

import { preserveFilesForDebugging } from './preserveFilesForDebugging';

describe('preserveFilesForDebugging saved request keys split on spaces, colons and brackets', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-save-'));
    vi.stubEnv('TMPDIR', tmpRoot);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const saveAndRead = (body: unknown): string => {
    preserveFilesForDebugging(
      { body } as unknown as express.Request,
      [],
      new Error('conversion broke')
    );
    const debugBase = path.join(tmpRoot, 'debug');
    const [saved] = fs.readdirSync(debugBase);
    return fs.readFileSync(path.join(debugBase, saved, 'request.json'), 'utf8');
  };

  it.each(['user sid', 'db:pwd', 'session id: sid', 'user[ pwd ]'])(
    'masks the %s value',
    (key) => {
      const value = 'fAkEsEpArAtOrSaVeD4t5u';

      const saved = saveAndRead({
        deck: 'Biology',
        [key]: value,
        items: [{ [key]: value }],
      });

      expect(saved).not.toContain(value);
      expect(JSON.parse(saved)).toEqual({
        deck: 'Biology',
        [key]: '[redacted]',
        items: [{ [key]: '[redacted]' }],
      });
    }
  );

  it.each(['front side', 'side[0]', 'inside[page]', 'tab:inside'])(
    'keeps the %s value readable',
    (key) => {
      const body = { [key]: 'left', items: [{ [key]: 'left' }] };

      expect(JSON.parse(saveAndRead(body))).toEqual(body);
    }
  );
});
