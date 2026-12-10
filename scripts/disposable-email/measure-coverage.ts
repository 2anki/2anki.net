import { readFileSync } from 'node:fs';

import { formatCoverage, measureCoverage, parseDomainCounts } from './coverage';

const USAGE = [
  'Usage: <domain-count rows> | npx tsx scripts/disposable-email/measure-coverage.ts',
  '',
  'Reads lines of "<domain>\\t<accounts>" on stdin, for example the output of',
  "  select split_part(lower(email), '@', 2), count(*) from users group by 1",
  'run with the read-only role, and prints what share of domains and accounts',
  'the domain list and the mail host signal each catch. It prints shares only,',
  'never a domain, and writes nothing.',
].join('\n');

async function main() {
  if (process.argv.includes('--help')) {
    console.info(USAGE);
    return;
  }
  const rows = parseDomainCounts(readFileSync(0, 'utf-8'));
  console.info(formatCoverage(await measureCoverage(rows)));
}

main().catch((error) => {
  console.error('[measure-coverage] failed:', error);
  process.exitCode = 1;
});
