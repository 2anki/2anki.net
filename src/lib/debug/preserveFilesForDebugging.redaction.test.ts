import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';

import { preserveFilesForDebugging } from './preserveFilesForDebugging';

describe('preserveFilesForDebugging redaction', () => {
  const debugBase = path.join(os.tmpdir(), 'debug');
  const token = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
  const stripeId = 'cus_FaKe0123456789';
  let created: string[] = [];
  let logged: string[] = [];

  beforeEach(() => {
    fs.mkdirSync(debugBase, { recursive: true });
    const before = fs.readdirSync(debugBase);
    logged = [];
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });

    const error = new Error(`Lookup failed for /users/r/${token}`);
    error.stack = `Error: Checkout failed for ${stripeId}\n    at lookup (/srv/app.js:1:1)`;
    preserveFilesForDebugging(
      { body: {} } as unknown as express.Request,
      [],
      error
    );

    created = fs
      .readdirSync(debugBase)
      .filter((name) => !before.includes(name))
      .filter((name) =>
        readErrorFile(name).includes('Lookup failed for /users/r/')
      );
  });

  const readErrorFile = (name: string) => {
    const file = path.join(debugBase, name, 'error.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };

  afterEach(() => {
    created.forEach((name) =>
      fs.rmSync(path.join(debugBase, name), { recursive: true, force: true })
    );
    vi.restoreAllMocks();
  });

  it('keeps a one-time token and a Stripe id out of the saved error.txt', () => {
    expect(created).toHaveLength(1);
    const saved = readErrorFile(created[0]);

    expect(saved).not.toContain(token);
    expect(saved).not.toContain(stripeId);
    expect(saved).toContain('Lookup failed for /users/r/<redacted>');
    expect(saved).toContain('Checkout failed for <stripe_id>');
  });

  it('keeps a one-time token and a Stripe id out of the logged error', () => {
    const output = logged.join('\n');

    expect(output).toContain('Lookup failed for /users/r/<redacted>');
    expect(output).not.toContain(token);
    expect(output).not.toContain(stripeId);
  });
});
