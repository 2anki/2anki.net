import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';

import { preserveFilesForDebugging } from './preserveFilesForDebugging';

const SECRET_KEYS = [
  'code',
  'state',
  'handoff',
  'verifier',
  'code_verifier',
  'claim_uid',
  'challenge',
  't',
  'uid',
  'token',
  'password',
  'secret',
  'Code',
  'STATE',
  'Handoff',
  'VERIFIER',
  'Code_Verifier',
  'Claim_UID',
];

describe('preserveFilesForDebugging saved request', () => {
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

  it.each(SECRET_KEYS)('masks the top-level %s value', (key) => {
    const value = 'fAkEtOpLeVeLvAlUe9j8k7l6';

    const saved = saveAndRead({ deck: 'Biology', [key]: value });

    expect(saved).not.toContain(value);
    expect(JSON.parse(saved)).toEqual({ deck: 'Biology', [key]: '[redacted]' });
  });

  it.each(SECRET_KEYS)(
    'masks the %s value nested in objects and arrays',
    (key) => {
      const value = 'fAkEnEsTeDvAlUe4n3o2p1';

      const saved = saveAndRead({
        grant: { app: { [key]: value, deck: 'Biology' } },
        items: [{ [key]: value, page: 2 }],
      });

      expect(saved).not.toContain(value);
      expect(JSON.parse(saved)).toEqual({
        grant: { app: { [key]: '[redacted]', deck: 'Biology' } },
        items: [{ [key]: '[redacted]', page: 2 }],
      });
    }
  );

  it('masks a one-time token inside a return address value', () => {
    const value = 'fAkErEtUrNtOkEn5q6r7s8';

    const saved = saveAndRead({
      returnTo: `https://2anki.net/login?token=${value}`,
    });

    expect(saved).not.toContain(value);
    expect(JSON.parse(saved)).toEqual({
      returnTo: 'https://2anki.net/login?token=<redacted>',
    });
  });

  it.each([
    'jws',
    'csrf',
    'cookie',
    'jwt',
    'authorization',
    'session',
    'refresh_token',
    'access_token',
    'api_key',
    'apikey',
    'client_secret',
    'X-CSRF-Token',
    'Cookie',
    'JWT',
  ])('masks the %s session or API value', (key) => {
    const value = 'fAkEsEsSiOnSaVeD2w3x4y';

    const saved = saveAndRead({ deck: 'Biology', [key]: value });

    expect(saved).not.toContain(value);
    expect(JSON.parse(saved)).toEqual({ deck: 'Biology', [key]: '[redacted]' });
  });

  it.each([
    'xsrf',
    '_xsrf',
    'XSRF',
    'X-XSRF',
    'sid',
    'SID',
    'connect.sid',
    'session_sid',
    'sessionSid',
    'user_sid',
    'userSid',
    'x-sid',
    'pwd',
    'PWD',
    'user_pwd',
    'userPwd',
    'db.pwd',
    'user[sid]',
    'sid[]',
    'user[pwd]',
    'sid2',
    'sids',
    'userSIDs',
    'USERSID',
    'user_sid2',
    'pwd1',
    'PWDs',
    'pwdHint',
    'user[sid2]',
    'user[SIDs]',
    'user[pwd1]',
    'SIDHash',
    'SIDValue',
    'PWDHash',
    'userSId',
    'PWd',
    'sidToken',
    'pwdHash',
    'xsrfValue',
    'sessionIdHash',
    'sid2hash',
    '\uff33\uff29\uff24\uff28\uff41\uff53\uff48',
  ])('masks the %s xsrf, session id or password value', (key) => {
    const value = 'fAkExSrFsIdSaVeD8w9x0y';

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
  });

  it.each([
    'side',
    'inside',
    'sidebar',
    'Sidebar',
    'considerSide',
    'consider',
    'residence',
    'inside_page',
    'pwdx',
    'residual',
    'sides',
    'subsidy',
    'insider',
    'considered',
    'Considered',
    'INSIDE',
    'side2',
    '\uff53\uff49\uff44\uff45',
  ])('keeps the %s value readable', (key) => {
    const body = { [key]: 'left', items: [{ [key]: 'left' }] };

    expect(JSON.parse(saveAndRead(body))).toEqual(body);
  });

  it('masks a key that only contains cookie, as cookieConsent, by design', () => {
    expect(
      JSON.parse(saveAndRead({ cookieConsent: 'accepted', deck: 'Biology' }))
    ).toEqual({ cookieConsent: '[redacted]', deck: 'Biology' });
  });

  it('indents the saved request by two spaces', () => {
    const saved = saveAndRead({
      deck: 'Biology',
      token: 'fAkEiNdEnTtOkEn6z7a8b',
      settings: { tags: ['cell'] },
    });

    expect(saved).toBe(
      JSON.stringify(
        {
          deck: 'Biology',
          token: '[redacted]',
          settings: { tags: ['cell'] },
        },
        null,
        2
      )
    );
  });

  it('keeps ordinary body keys readable', () => {
    const body = {
      'share-files-for-debugging': 'true',
      deck_name: 'Biology',
      source: 'upload',
      settings: { 'cloze-model-name': 'Cloze', tags: ['cell', 'dna'] },
      pages: [{ title: 'Week 1', count: 3 }],
    };

    expect(JSON.parse(saveAndRead(body))).toEqual(body);
  });
});
