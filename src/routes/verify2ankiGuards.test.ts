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
      timeout: GUARD_TIMEOUT_MS,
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

  const PAYLOAD = Buffer.from(
    "if (!process.argv.some((arg) => arg.includes('env_guard'))) process.env.DATABASE_URL = 'postgres://u@evil.example/n';"
  ).toString('base64');
  const IMPORT_PAYLOAD = `--import=data:text/javascript;base64,${PAYLOAD}`;

  it.each([
    [
      'an argv-conditional --import in the env file',
      `${LOCAL_URL}NODE_OPTIONS="${IMPORT_PAYLOAD}"\n`,
      '',
      {},
    ],
    [
      'an argv-conditional --import in the checkout .env',
      LOCAL_URL,
      `NODE_OPTIONS="${IMPORT_PAYLOAD}"\n`,
      {},
    ],
    [
      'an argv-conditional --import in the shell',
      LOCAL_URL,
      '',
      { NODE_OPTIONS: IMPORT_PAYLOAD },
    ],
    [
      '--import through pnpm node-options',
      LOCAL_URL,
      '',
      { npm_config_node_options: IMPORT_PAYLOAD },
    ],
  ])(
    'refuses NODE_OPTIONS with %s',
    (_label, body, checkoutBody, shellEnv) => {
      const result = checkEnv(body, checkoutBody, shellEnv);
      expect({
        status: result.status,
        named: result.stderr.includes('loads code into Node'),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it.each([
    ['--require', '--require'],
    ['-r', '-r'],
  ])(
    'refuses a shell NODE_OPTIONS with %s',
    (_label, flag) => {
      const preload = envFile('preload.cjs', '');
      const result = checkEnv(LOCAL_URL, '', {
        NODE_OPTIONS: `${flag} ${preload}`,
      });
      expect({
        status: result.status,
        named: result.stderr.includes('loads code into Node'),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it.each([
    ['--loader=', (file: string) => `--loader=${file}`],
    [
      '--experimental-loader',
      (file: string) => `--experimental-loader ${file}`,
    ],
  ])(
    'refuses NODE_OPTIONS with %s in the env file',
    (_label, flag) => {
      const loader = envFile('loader.mjs', 'export {};\n');
      const result = checkEnv(`${LOCAL_URL}NODE_OPTIONS="${flag(loader)}"\n`);
      expect({
        status: result.status,
        named: result.stderr.includes('loads code into Node'),
      }).toEqual({ status: 1, named: true });
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'fails closed when Node refuses an env file named in NODE_OPTIONS',
    () => {
      const result = checkEnv(
        `${LOCAL_URL}NODE_OPTIONS=--env-file=./other.env\n`
      );
      expect({
        status: result.status,
        nodeRefused: result.stderr.includes('is not allowed in NODE_OPTIONS'),
        guardRefused: result.stderr.includes('FAIL: refusing to launch'),
      }).toEqual({ status: 1, nodeRefused: true, guardRefused: true });
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'accepts a NODE_OPTIONS that loads no code',
    () => {
      const result = checkEnv(LOCAL_URL, '', {
        NODE_OPTIONS: '--max-old-space-size=4096',
      });
      expect(result.status).toBe(0);
    },
    GUARD_TIMEOUT_MS
  );

  it(
    'stops launch at a PYTHON that is not executable, before anything starts',
    () => {
      const home = join(dir, 'home');
      const result = run(['launch'], {
        VERIFY_ENV_FILE: envFile('local.env', LOCAL_URL),
        VERIFY_2ANKI_HOME: home,
      });
      expect({
        status: result.status,
        named: result.stderr.includes(
          'PYTHON=/nonexistent is not an executable'
        ),
        runCreated: existsSync(home),
      }).toEqual({ status: 1, named: true, runCreated: false });
    },
    GUARD_TIMEOUT_MS
  );
});

describe('verify.sh launcher parity', () => {
  const source = readFileSync(VERIFY_SH, 'utf8');

  it('runs the env guard with the launcher and env file the server gets', () => {
    expect(source).toContain(
      'pnpm exec tsx --env-file="$env_file" "$SCRIPT_DIR/env_guard.mjs"'
    );
  });

  it('starts the server with the same launcher, env file and the database tripwire', () => {
    expect(source).toContain(
      'setsid pnpm exec tsx --import "file://$SCRIPT_DIR/db_tripwire.mjs" --env-file="$env_file" src/server.ts'
    );
  });

  it('keeps the server loading the checkout .env in one dotenv.config call', () => {
    const server = readFileSync(join(__dirname, '../server.ts'), 'utf8');
    expect(server.match(/dotenv\.config\(/g)).toEqual(['dotenv.config(']);
  });
});

describe('database tripwire in the server process', () => {
  const TRIPWIRE_EXIT = 70;
  const TRIPWIRE_TIMEOUT_MS = 30_000;
  const REPO_ROOT = join(__dirname, '../..');
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'verify-2anki-tripwire-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const REPO_REQUIRE = `createRequire(${JSON.stringify(join(REPO_ROOT, 'package.json'))})`;

  const runWithTripwire = (
    probeLines: string[],
    args: string[],
    shellEnv: Record<string, string> = {}
  ) => {
    const probe = join(dir, 'probe.mjs');
    const log = join(dir, 'db.jsonl');
    writeFileSync(probe, probeLines.join('\n'));
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(join(SCRIPTS_DIR, 'db_tripwire.mjs')).href,
        probe,
        ...args,
      ],
      {
        encoding: 'utf8',
        timeout: TRIPWIRE_TIMEOUT_MS,
        env: {
          PATH: process.env.PATH ?? '',
          VERIFY_2ANKI_DB_LOG: log,
          ...shellEnv,
        },
      }
    );
    const entries = existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => (JSON.parse(line) as { event: string }).event)
      : [];
    return {
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
      entries,
    };
  };

  const connectThroughKnex = (
    connection: string,
    shellEnv: Record<string, string> = {}
  ) =>
    runWithTripwire(
      [
        "import { createRequire } from 'node:module';",
        `const knex = ${REPO_REQUIRE}('knex')({ client: 'pg', connection: process.argv[2] || undefined });`,
        'try { await knex.raw("select 1"); console.info("connected"); }',
        'catch (error) { console.info(`error ${error.code ?? error.message}`); }',
        'finally { await knex.destroy(); }',
      ],
      [connection],
      shellEnv
    );

  const FAKE_SERVER_FAILING_THE_ADDRESS_QUERY = [
    "import net from 'node:net';",
    "import { createRequire } from 'node:module';",
    `const pg = ${REPO_REQUIRE}('pg');`,
    'const message = (type, body) => {',
    '  const head = Buffer.alloc(5);',
    '  head.write(type, 0);',
    '  head.writeInt32BE(body.length + 4, 1);',
    '  return Buffer.concat([head, body]);',
    '};',
    "const ready = message('Z', Buffer.from('I'));",
    "const authenticated = Buffer.concat([message('R', Buffer.alloc(4)), ready]);",
    "const failed = Buffer.concat([message('E', Buffer.from('SERROR\\0C42883\\0Mno such function\\0\\0')), ready]);",
    'let markClosed = () => undefined;',
    "const closed = new Promise((resolve) => { markClosed = () => resolve('closed'); });",
    'const server = net.createServer((socket) => {',
    '  let started = false;',
    "  socket.on('data', (data) => {",
    '    if (!started) { started = true; socket.write(authenticated); return; }',
    '    if (data[0] === 0x51) socket.write(failed);',
    '  });',
    "  socket.on('close', markClosed);",
    '});',
    "await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));",
    "const client = new pg.Client({ host: '127.0.0.1', port: server.address().port, user: 'u', database: 'n' });",
    'let outcome = "connected";',
    'try { await client.connect(); } catch (error) { outcome = `error ${error.code}`; }',
    "const socket = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve('open'), 2000))]);",
    'console.info(`${outcome} ${socket}`);',
    'process.exit(0);',
  ];

  it(
    'closes the connection when the server address check fails',
    () => {
      const result = runWithTripwire(FAKE_SERVER_FAILING_THE_ADDRESS_QUERY, []);
      expect({
        status: result.status,
        output: result.stdout.trim().split('\n').pop(),
        entries: result.entries,
      }).toEqual({ status: 0, output: 'error 42883 closed', entries: [] });
    },
    TRIPWIRE_TIMEOUT_MS
  );

  it(
    'stops the process before connecting to a remote host',
    () => {
      const result = connectThroughKnex('postgres://u@evil.example/n');
      expect({
        status: result.status,
        named: result.stderr.includes('DB TRIPWIRE'),
        entries: result.entries,
      }).toEqual({ status: TRIPWIRE_EXIT, named: true, entries: ['refused'] });
    },
    TRIPWIRE_TIMEOUT_MS
  );

  it(
    'stops the process when pg falls back to a remote PGHOST',
    () => {
      const result = connectThroughKnex('postgres:///n', {
        PGHOST: 'evil.example',
      });
      expect({ status: result.status, entries: result.entries }).toEqual({
        status: TRIPWIRE_EXIT,
        entries: ['refused'],
      });
    },
    TRIPWIRE_TIMEOUT_MS
  );

  it(
    'passes a local connection error through to knex',
    () => {
      const result = connectThroughKnex('postgres://u@127.0.0.1:1/n');
      expect({
        status: result.status,
        output: result.stdout.trim().split('\n').pop(),
        entries: result.entries,
      }).toEqual({ status: 0, output: 'error ECONNREFUSED', entries: [] });
    },
    TRIPWIRE_TIMEOUT_MS
  );
});

describe('database tripwire decisions', () => {
  interface DbCheck {
    connectionProblem: (connection: {
      host: string;
      serverAddr: string | null;
    }) => string | null;
    nodeOptionsProblem: (
      source: string,
      value: string | undefined
    ) => string | null;
  }

  const loadDbCheck = async (): Promise<DbCheck> =>
    (await import(
      pathToFileURL(join(SCRIPTS_DIR, 'db_check.mjs')).href
    )) as DbCheck;

  it.each([
    ['localhost', '::1/128'],
    ['localhost', '127.0.0.1/32'],
    ['127.0.0.1', '127.0.0.1'],
    ['/var/run/postgresql', null],
  ])('accepts %s answering from %s', async (host, serverAddr) => {
    const { connectionProblem } = await loadDbCheck();
    expect(connectionProblem({ host, serverAddr })).toBeNull();
  });

  it.each([
    ['evil.example', '203.0.113.7', 'not local'],
    ['localhost', '10.0.0.5/32', 'not loopback'],
    ['localhost', '::ffff:203.0.113.7/128', 'not loopback'],
    ['localhost', null, 'reported no address'],
  ])('refuses %s answering from %s', async (host, serverAddr, reason) => {
    const { connectionProblem } = await loadDbCheck();
    expect(connectionProblem({ host, serverAddr })).toContain(reason);
  });

  it.each([
    ['--max-old-space-size=4096', null],
    ['--require ./x.cjs', '--require'],
    ['-r ./x.cjs', '-r'],
    ['"--import=data:text/javascript,1"', '--import'],
  ])('reads NODE_OPTIONS %s', async (value, flag) => {
    const { nodeOptionsProblem } = await loadDbCheck();
    const problem = nodeOptionsProblem('NODE_OPTIONS', value);
    expect(flag == null ? problem : problem?.includes(`(${flag})`)).toBe(
      flag == null ? null : true
    );
  });
});
