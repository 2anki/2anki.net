import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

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

describe('drive.mjs wiring', () => {
  const source = readFileSync(join(SCRIPTS_DIR, 'drive.mjs'), 'utf8');

  it('navigates only to URLs the route guard resolved', () => {
    const gotoArguments = [...source.matchAll(/page\.goto\(([^,)]+)/g)].map(
      (match) => match[1]
    );
    expect(gotoArguments.length).toBeGreaterThan(0);
    expect(new Set(gotoArguments)).toEqual(new Set(['target']));
  });

  it('assigns every target from appRouteUrl', () => {
    const assignments = [...source.matchAll(/const target = (\w+)\(/g)].map(
      (match) => match[1]
    );
    expect(new Set(assignments)).toEqual(new Set(['appRouteUrl']));
  });

  it('takes its base URL from localBaseUrl', () => {
    expect(source).toMatch(/const BASE_URL = localBaseUrl\(/);
  });
});

describe('verify.sh env guard', () => {
  const GUARD_TIMEOUT_MS = 30_000;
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

  const run = (args: string[], shellEnv: Record<string, string> = {}) =>
    spawnSync('bash', [VERIFY_SH, ...args], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? dir,
        PYTHON: '/nonexistent',
        ...shellEnv,
      },
    });

  const checkEnv = (
    body: string,
    checkoutBody = '',
    shellEnv: Record<string, string> = {}
  ) =>
    run(
      [
        'check-env',
        envFile('candidate.env', body),
        envFile('checkout.env', checkoutBody),
      ],
      shellEnv
    );

  it.each([
    [
      'a host= query parameter',
      'DATABASE_URL=postgres://a@localhost/n?host=db.example.com\n',
      '',
      'not local',
    ],
    [
      'a hostaddr= query parameter',
      'DATABASE_URL=postgres://a@localhost/n?hostaddr=203.0.113.7\n',
      '',
      'not local',
    ],
    [
      'PGHOST in the file',
      'DATABASE_URL=postgres:///n\nPGHOST=db.example.com\n',
      '',
      'not local',
    ],
    [
      'an export line',
      'export DATABASE_URL=postgres://u@db.example.com/n\n',
      '',
      'not local',
    ],
    [
      'export NODE_ENV',
      'export NODE_ENV=production\n',
      '',
      'NODE_ENV=production',
    ],
    [
      'an inline comment',
      'NODE_ENV=production # deploy\n',
      '',
      'NODE_ENV=production',
    ],
    ['trailing spaces', 'NODE_ENV=production   \n', '', 'NODE_ENV=production'],
    [
      'a quoted remote URL',
      'DATABASE_URL="postgres://u@db.example.com:5432/n"\n',
      '',
      'not local',
    ],
    [
      'singapore with a comment',
      'INSTANCE_ID=singapore # asia\n',
      '',
      'INSTANCE_ID=singapore',
    ],
    [
      'a scheme with no slashes',
      'DATABASE_URL=http:u:p@evil.example:6543/n\n',
      '',
      'DATABASE_URL',
    ],
    ['a ws: scheme', 'DATABASE_URL=ws:u@evil.example/n\n', '', 'DATABASE_URL'],
    [
      'a wss: scheme',
      'DATABASE_URL=wss:u@evil.example/n\n',
      '',
      'DATABASE_URL',
    ],
    [
      'an https:/ scheme',
      'DATABASE_URL=https:/u@evil.example/n\n',
      '',
      'DATABASE_URL',
    ],
    [
      'an http:\\\\ scheme',
      'DATABASE_URL=http:\\\\u@evil.example/n\n',
      '',
      'DATABASE_URL',
    ],
    [
      'a multiline quoted value',
      'DATABASE_URL="postgres://u@localhost/n\n?host=evil.example"\n',
      '',
      'DATABASE_URL',
    ],
    [
      'a BOM hiding the local URL, filled from the checkout .env',
      `${BYTE_ORDER_MARK}DATABASE_URL=postgres://a@localhost/n\n`,
      "DATABASE_URL='postgres://a@localhost/n'?host=evil.example'\n",
      'not local',
    ],
    [
      'a double-quote mismatch in the checkout .env',
      '',
      'DATABASE_URL="postgres://a@localhost/n\\"?host=evil.example"\n',
      'not local',
    ],
    [
      'a remote URL only in the checkout .env',
      '',
      'DATABASE_URL=postgres://u@db.example.com/n\n',
      'not local',
    ],
    [
      'a live Stripe secret key',
      'STRIPE_SECRET_KEY=sk_live_0000\n',
      '',
      'STRIPE_SECRET_KEY',
    ],
    [
      'a live Stripe restricted key',
      'STRIPE_KEY=rk_live_0000\n',
      '',
      'STRIPE_KEY',
    ],
    ['a SendGrid key', 'SENDGRID_API_KEY=SG.0000\n', '', 'SENDGRID_API_KEY'],
    [
      'PGHOSTADDR in the file',
      'DATABASE_URL=postgres://a@localhost/n\nPGHOSTADDR=203.0.113.7\n',
      '',
      'not local',
    ],
  ])(
    'refuses %s and names the reason',
    (_label, body, checkoutBody, reason) => {
      const result = checkEnv(body, checkoutBody);
      expect({
        status: result.status,
        named: result.stderr.includes(reason),
      }).toEqual({
        status: 1,
        named: true,
      });
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'refuses PGHOST from the shell',
    () => {
      const result = checkEnv('DATABASE_URL=postgres:///n\n', '', {
        PGHOST: 'db.example.com',
      });
      expect({
        status: result.status,
        named: result.stderr.includes('not local'),
      }).toEqual({
        status: 1,
        named: true,
      });
    },
    GUARD_TIMEOUT_MS
  );

  const LOCAL_URL = 'DATABASE_URL=postgres://a@localhost/n\n';

  it.each([
    ['in the shell', '', '', { PGHOST: 'evil.example' }],
    ['in the env file', 'PGHOST=evil.example\n', '', {}],
    ['in the checkout .env', '', 'PGHOST=evil.example\n', {}],
  ])(
    'refuses PGHOST %s when DATABASE_URL is only in the checkout .env',
    (_label, body, checkoutExtra, shellEnv) => {
      const result = checkEnv(body, `${LOCAL_URL}${checkoutExtra}`, shellEnv);
      expect({
        status: result.status,
        named: result.stderr.includes('"evil.example" is not local'),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it.each([
    ['PGHOSTADDR in the shell', { PGHOSTADDR: '203.0.113.7' }, 'PGHOSTADDR'],
    ['PGSERVICE in the shell', { PGSERVICE: 'prod' }, 'PGSERVICE'],
    ['PGHOST in a host list', { PGHOST: 'localhost,evil.example' }, 'PGHOST'],
  ])(
    'refuses %s whatever DATABASE_URL says',
    (_label, shellEnv, reason) => {
      const result = checkEnv(LOCAL_URL, '', shellEnv);
      expect({
        status: result.status,
        named: result.stderr.includes(reason),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'refuses PGSERVICE from the env file',
    () => {
      const result = checkEnv(`${LOCAL_URL}PGSERVICE=prod\n`);
      expect({
        status: result.status,
        named: result.stderr.includes('PGSERVICE'),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it.each([
    ['localhost', 'DATABASE_URL=postgres://a@localhost/n\n'],
    ['127.0.0.1 with a port', 'DATABASE_URL=postgresql://a@127.0.0.1:5432/n\n'],
    [
      'a unix socket host',
      'DATABASE_URL=postgres://a@/n?host=/var/run/postgresql\n',
    ],
    [
      'development with a comment',
      'NODE_ENV=development # local\nPGHOST=127.0.0.1\n',
    ],
    ['no DATABASE_URL at all', 'PORT=2020\n'],
    ['a Stripe test key', 'STRIPE_SECRET_KEY=sk_test_0000\n'],
    ['a developer Anthropic key', 'ANTHROPIC_API_KEY=sk-ant-0000\n'],
  ])(
    'accepts %s',
    (_label, body) => {
      expect(checkEnv(body).status).toBe(0);
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'refuses at launch before it starts anything',
    () => {
      const home = join(dir, 'home');
      const result = run(['launch'], {
        VERIFY_ENV_FILE: envFile(
          'remote.env',
          'DATABASE_URL=postgres://u@db.example.com/n\n'
        ),
        VERIFY_2ANKI_HOME: home,
      });
      expect({
        status: result.status,
        named: result.stderr.includes('not local'),
        runCreated: existsSync(home),
      }).toEqual({ status: 1, named: true, runCreated: false });
    },
    GUARD_TIMEOUT_MS
  );
});
