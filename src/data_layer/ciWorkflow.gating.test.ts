import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOW = readFileSync(
  path.join(REPO_ROOT, '.github', 'workflows', 'server.yml'),
  'utf8'
);
const DATABASE_URL_GATE =
  /^const RUN_INTEGRATION = process\.env\.DATABASE_URL != null;$/m;
const SKIPS_A_SUITE = /\b(describe|it|test)\.(skip|skipIf|runIf)\b/;

function testFiles(): string[] {
  return readdirSync(path.join(REPO_ROOT, 'src'), {
    recursive: true,
    encoding: 'utf8',
  })
    .filter((file) => file.endsWith('.test.ts'))
    .map((file) => path.posix.join('src', file.split(path.sep).join('/')))
    .sort();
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

describe('DATABASE_URL-gated suites', () => {
  it('gate on the one idiom the test-pg drift check can find', () => {
    const otherGates = testFiles().filter((file) => {
      const source = readFileSync(path.join(REPO_ROOT, file), 'utf8');
      return (
        source.includes('process.env.DATABASE_URL') &&
        SKIPS_A_SUITE.test(source) &&
        !DATABASE_URL_GATE.test(source)
      );
    });

    expect(otherGates).toEqual([]);
  });

  it('skip in the test shards, which set no DATABASE_URL', () => {
    const shardJob = jobBlock(WORKFLOW, 'test-shard');

    expect(shardJob.startsWith('  test-shard:\n')).toBe(true);
    expect(shardJob).not.toContain('DATABASE_URL');
  });
});

describe('sharded test job', () => {
  it('runs all four quarters of the suite', () => {
    const shardJob = jobBlock(WORKFLOW, 'test-shard').split('\n');

    expect(shardJob).toEqual(
      expect.arrayContaining([
        '        shard: [1, 2, 3, 4]',
        '        run: pnpm exec vitest run --shard=${{ matrix.shard }}/4',
      ])
    );
  });

  it('fails the required check unless every shard succeeded', () => {
    const aggregate = jobBlock(WORKFLOW, 'test').split('\n');

    expect(aggregate).toEqual(
      expect.arrayContaining([
        '    name: test (22.20.0)',
        '    needs: test-shard',
        '    if: always()',
        '          if [ "${{ needs.test-shard.result }}" != "success" ]; then',
        '            exit 1',
      ])
    );
  });
});
