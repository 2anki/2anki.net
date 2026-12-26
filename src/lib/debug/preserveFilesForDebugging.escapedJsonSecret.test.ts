import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';

import { preserveFilesForDebugging } from './preserveFilesForDebugging';

describe('preserveFilesForDebugging with a password in escaped JSON', () => {
  const debugBase = path.join(os.tmpdir(), 'debug');
  const leakedValue = 'hunter2x';
  const marker = 'escaped-json-error-marker';
  let created: string[] = [];

  const readErrorFile = (name: string) => {
    const file = path.join(debugBase, name, 'error.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };

  beforeEach(() => {
    fs.mkdirSync(debugBase, { recursive: true });
    const before = fs.readdirSync(debugBase);
    vi.spyOn(console, 'info').mockImplementation(() => {});

    preserveFilesForDebugging(
      { body: {} } as unknown as express.Request,
      [],
      new Error(`${marker} {"error":"{\\"password\\":\\"${leakedValue}\\"}"}`)
    );

    created = fs
      .readdirSync(debugBase)
      .filter((name) => !before.includes(name))
      .filter((name) => readErrorFile(name).includes(marker));
  });

  afterEach(() => {
    created.forEach((name) =>
      fs.rmSync(path.join(debugBase, name), { recursive: true, force: true })
    );
    vi.restoreAllMocks();
  });

  it('masks the password in the saved error.txt', () => {
    expect(created).toHaveLength(1);
    const saved = readErrorFile(created[0]);

    expect(saved).toContain('<redacted>');
    expect(saved).not.toContain(leakedValue);
  });
});
