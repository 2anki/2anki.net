import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPTS_DIR = join(
  __dirname,
  '../../.claude/skills/verify-2anki/scripts'
);
const VERIFY_SH = join(SCRIPTS_DIR, 'verify.sh');
const BASE_URL = 'http://localhost:3000';
const USAGE = 'usage';

interface DriveGuards {
  appRouteUrl: (route: string, baseUrl: string, usage: string) => string;
  localBaseUrl: (candidate: string) => string;
}

const loadGuards = async (): Promise<DriveGuards> =>
  (await import(
    pathToFileURL(join(SCRIPTS_DIR, 'guards.mjs')).href
  )) as DriveGuards;

describe('drive.mjs route guard', () => {
  it.each([
    ['//evil.example'],
    ['/\\evil.example'],
    ['/\t/evil.example'],
    ['/\\\\evil.example/upload'],
    ['https://evil.example/'],
  ])('refuses %j, which leaves the local app', async (route) => {
    const { appRouteUrl } = await loadGuards();
    expect(() => appRouteUrl(route, BASE_URL, USAGE)).toThrow(USAGE);
  });

  it.each([
    ['/upload', `${BASE_URL}/upload`],
    ['/login?redirect=%2Fnotion', `${BASE_URL}/login?redirect=%2Fnotion`],
  ])('resolves %s on the local app', async (route, expected) => {
    const { appRouteUrl } = await loadGuards();
    expect(appRouteUrl(route, BASE_URL, USAGE)).toBe(expected);
  });

  it.each([['http://example.com'], ['http://localhost.evil.example:3000']])(
    'refuses the base URL %s',
    async (candidate) => {
      const { localBaseUrl } = await loadGuards();
      expect(() => localBaseUrl(candidate)).toThrow('VERIFY_BASE_URL');
    }
  );
});

describe('verify.sh env guard', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'verify-2anki-env-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const envFile = (name: string, body: string): string => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };

  const checkEnv = (files: string[], shellEnv: Record<string, string> = {}) =>
    spawnSync('bash', [VERIFY_SH, 'check-env', ...files], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: dir, ...shellEnv },
    }).status;

  it.each([
    [
      'a host= query parameter',
      'DATABASE_URL=postgres://a@localhost/n?host=db.example.com\n',
    ],
    [
      'a hostaddr= query parameter',
      'DATABASE_URL=postgres://a@localhost/n?hostaddr=203.0.113.7\n',
    ],
    [
      'PGHOST in the file',
      'DATABASE_URL=postgres:///n\nPGHOST=db.example.com\n',
    ],
    ['an export line', 'export DATABASE_URL=postgres://u@db.example.com/n\n'],
    ['export NODE_ENV', 'export NODE_ENV=production\n'],
    ['an inline comment', 'NODE_ENV=production # deploy\n'],
    ['trailing spaces', 'NODE_ENV=production   \n'],
    [
      'a quoted remote URL',
      'DATABASE_URL="postgres://u@db.example.com:5432/n"\n',
    ],
    ['singapore with a comment', 'INSTANCE_ID=singapore # asia\n'],
  ])('refuses %s', (_label, body) => {
    expect(checkEnv([envFile('candidate.env', body)])).toBe(1);
  });

  it('refuses PGHOST from the shell', () => {
    const file = envFile('local.env', 'DATABASE_URL=postgres:///n\n');
    expect(checkEnv([file], { PGHOST: 'db.example.com' })).toBe(1);
  });

  it('refuses when a later env file is unsafe', () => {
    const local = envFile(
      'local.env',
      'DATABASE_URL=postgres://a@localhost/n\n'
    );
    const remote = envFile(
      'remote.env',
      'DATABASE_URL=postgres://u@db.example.com/n\n'
    );
    expect(checkEnv([local, remote])).toBe(1);
  });

  it.each([
    ['localhost', 'DATABASE_URL=postgres://a@localhost/n\n'],
    [
      'a unix socket host',
      'DATABASE_URL=postgres://a@/n?host=/var/run/postgresql\n',
    ],
    [
      'development with a comment',
      'NODE_ENV=development # local\nPGHOST=127.0.0.1\n',
    ],
  ])('accepts %s', (_label, body) => {
    expect(checkEnv([envFile('candidate.env', body)])).toBe(0);
  });
});
