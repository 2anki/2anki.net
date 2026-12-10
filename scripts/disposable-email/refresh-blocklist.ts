import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  BLOCKLIST_COMMIT,
  BLOCKLIST_REPOSITORY,
  BLOCKLIST_SHA256,
  blocklistUrl,
  buildVendoredBlocklist,
} from './blocklist';

const USAGE = [
  'Usage: npx tsx scripts/disposable-email/refresh-blocklist.ts',
  '',
  `Downloads the disposable-email-domains blocklist (${BLOCKLIST_REPOSITORY})`,
  'at the commit pinned in scripts/disposable-email/blocklist.ts, checks it',
  'against the pinned SHA-256 and rewrites',
  'src/lib/User/disposableEmail/disposableEmailDomains.json.',
  'To move to a newer list, set BLOCKLIST_COMMIT and BLOCKLIST_SHA256 to the',
  'new commit and the SHA-256 of its disposable_email_blocklist.conf first.',
].join('\n');

const OUTPUT = path.join(
  __dirname,
  '../../src/lib/User/disposableEmail/disposableEmailDomains.json'
);

async function main() {
  if (process.argv.includes('--help')) {
    console.info(USAGE);
    return;
  }
  const response = await fetch(blocklistUrl(BLOCKLIST_COMMIT));
  if (!response.ok) {
    throw new Error(`Download failed with HTTP ${response.status}`);
  }
  const vendored = buildVendoredBlocklist(
    await response.text(),
    BLOCKLIST_SHA256,
    BLOCKLIST_COMMIT
  );
  await writeFile(OUTPUT, `${JSON.stringify(vendored, null, 2)}\n`);
  console.info(
    `wrote ${vendored.domains.length} domains from ${vendored.commit}`
  );
}

main().catch((error) => {
  console.error('[refresh-blocklist] failed:', error);
  process.exitCode = 1;
});
