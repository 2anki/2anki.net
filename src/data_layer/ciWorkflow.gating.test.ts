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

  it('skip in the test job, which sets no DATABASE_URL', () => {
    const testJob = jobBlock(WORKFLOW, 'test');

    expect(testJob.startsWith('  test:\n')).toBe(true);
    expect(testJob).not.toContain('DATABASE_URL');
  });
});
