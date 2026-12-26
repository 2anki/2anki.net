import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOW = readFileSync(
  path.join(REPO_ROOT, '.github', 'workflows', 'server.yml'),
  'utf8'
);
const MIGRATE_ENTRY = 'src/data_layer/ciMigrate.ts';
const INTEGRATION_TEST_COUNT = 26;
const RUN_DATABASE = 'ci_${{ github.run_id }}_${{ github.run_attempt }}';
const SERVICE_URL = `postgresql://ci:ci@127.0.0.1:\${{ job.services.postgres.ports['5432'] }}/${RUN_DATABASE}`;
const DATABASE_URL_GATE =
  /^const RUN_INTEGRATION = process\.env\.DATABASE_URL != null;$/m;

function databaseGatedSuites(): string[] {
  return readdirSync(path.join(REPO_ROOT, 'src'), {
    recursive: true,
    encoding: 'utf8',
  })
    .filter((file) => file.endsWith('.test.ts'))
    .map((file) => path.posix.join('src', file.split(path.sep).join('/')))
    .filter((file) =>
      DATABASE_URL_GATE.test(readFileSync(path.join(REPO_ROOT, file), 'utf8'))
    )
    .sort();
}

function listedSuites(step: string): string[] {
  return [...step.matchAll(/^ {10}(src\/\S+\.test\.ts)$/gm)].map(
    ([, file]) => file
  );
}

function jobBlock(workflow: string, job: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) {
    return '';
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  const body = end === -1 ? rest : rest.slice(0, end);
  return [lines[start], ...body].join('\n');
}

function steps(job: string): string[] {
  const [, stepList = ''] = job.split('\n    steps:\n');
  return stepList
    .split(/\n(?= {6}- )/)
    .filter((step) => step.startsWith('      - '));
}

function stepNamed(job: string, name: string): string {
  return steps(job).find((step) => step.includes(`name: ${name}`)) ?? '';
}

const TEST_PG = jobBlock(WORKFLOW, 'test-pg');

describe('test-pg workflow job', () => {
  it('exists as its own job', () => {
    expect(TEST_PG.startsWith('  test-pg:\n')).toBe(true);
  });

  it('never runs on pull_request_target', () => {
    expect(WORKFLOW).not.toContain('pull_request_target');
  });

  it('reads no secrets', () => {
    expect(TEST_PG).not.toMatch(/secrets\./);
  });

  it('only reads repository contents', () => {
    expect(TEST_PG).toContain('    permissions:\n      contents: read\n');
    expect(TEST_PG).not.toMatch(/: write\b/);
  });

  it('runs against a postgres:14 service', () => {
    expect(TEST_PG).toContain('        image: postgres:14\n');
  });

  it('names the service database after this run', () => {
    expect(TEST_PG).toContain(`          POSTGRES_DB: ${RUN_DATABASE}\n`);
  });

  it('publishes the service on a random host port, never 5432', () => {
    expect(TEST_PG).toContain('        ports:\n          - 5432\n');
    expect(TEST_PG).not.toMatch(/5432:5432/);
  });

  it('sets no PG* variable anywhere in the job', () => {
    expect(TEST_PG).not.toMatch(/^\s+PG[A-Z_]*:/m);
  });

  it('points every DATABASE_URL at the mapped port and the run database', () => {
    const urls = [...TEST_PG.matchAll(/DATABASE_URL: (.*)$/gm)].map(
      ([, url]) => url
    );

    expect(urls).toEqual([SERVICE_URL, SERVICE_URL, SERVICE_URL]);
  });

  it('reads the cluster identity from inside the service container first', () => {
    const identity = stepNamed(TEST_PG, 'Read the service cluster identity');

    expect(steps(TEST_PG).indexOf(identity)).toBe(0);
    expect(identity).toContain(
      'SERVICE_CONTAINER: ${{ job.services.postgres.id }}'
    );
    expect(identity).toContain(`SERVICE_DATABASE: ${RUN_DATABASE}`);
    expect(identity).toContain('docker exec "$SERVICE_CONTAINER" psql');
    expect(identity).toContain('pg_control_system()');
    expect(identity).toContain(
      'echo "CI_PG_SYSTEM_IDENTIFIER=$identifier" >> "$GITHUB_ENV"'
    );
  });

  it('migrates through the guarded entry point in src', () => {
    const migrate = stepNamed(TEST_PG, 'Apply migrations');

    expect(migrate.split('\n')).toContain(
      `        run: pnpm exec tsx ${MIGRATE_ENTRY}`
    );
    expect(existsSync(path.join(REPO_ROOT, MIGRATE_ENTRY))).toBe(true);
  });

  it('reads the identity, then migrates, then tests, then gates', () => {
    const order = [
      'Read the service cluster identity',
      'Apply migrations',
      'Renewal audience integration test',
      'Refuse a skipped or empty run',
      'Database-gated integration tests',
      'Refuse a skipped or partial database-gated run',
    ].map((name) => steps(TEST_PG).indexOf(stepNamed(TEST_PG, name)));

    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((index) => index >= 0)).toBe(true);
  });

  it('pins the jq gate to the exact integration test count', () => {
    const gate = stepNamed(TEST_PG, 'Refuse a skipped or empty run');

    expect(gate).toContain(
      `jq -e '.numTotalTests == ${INTEGRATION_TEST_COUNT} and .numPassedTests == ${INTEGRATION_TEST_COUNT} and .numFailedTests == 0 and .numPendingTests == 0 and .numTodoTests == 0'`
    );
  });

  it('runs every suite gated on DATABASE_URL against the service', () => {
    const gated = stepNamed(TEST_PG, 'Database-gated integration tests');

    expect(listedSuites(gated)).toEqual(databaseGatedSuites());
  });

  it('pins the database-gated gate to the listed file count with no skips', () => {
    const listed = listedSuites(
      stepNamed(TEST_PG, 'Database-gated integration tests')
    );
    const gate = stepNamed(
      TEST_PG,
      'Refuse a skipped or partial database-gated run'
    );

    expect(listed.length).toBeGreaterThan(0);
    expect(gate).toContain(
      `jq -e '(.testResults | length) == ${listed.length} and all(.testResults[]; .status == "passed") and .numTotalTests > 0 and .numPassedTests == .numTotalTests and .numFailedTests == 0 and .numPendingTests == 0 and .numTodoTests == 0'`
    );
  });
});
