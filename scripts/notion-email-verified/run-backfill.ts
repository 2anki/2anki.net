import { getDatabase } from '../../src/data_layer';
import UsersRepository from '../../src/data_layer/UsersRepository';
import { backfillNotionEmailVerified } from './backfill';

const BATCH_SIZE = 500;

const USAGE = [
  'Usage: npx tsx --env-file=.env scripts/notion-email-verified/run-backfill.ts [--write]',
  '',
  'Finds every unconfirmed account created through a Notion sign-in whose',
  'stored Notion response names the same address with email_verified true,',
  'and no plan on that address, and prints how many it would confirm.',
  'Accounts created any other way are left to a live sign-in. Nothing is written',
  'without --write. Safe to run again: confirmed accounts no longer match.',
  'It prints counts only.',
].join('\n');

async function main() {
  if (process.argv.includes('--help')) {
    console.info(USAGE);
    return;
  }
  const write = process.argv.includes('--write');
  const database = getDatabase();
  try {
    const result = await backfillNotionEmailVerified(
      new UsersRepository(database),
      { write, batchSize: BATCH_SIZE }
    );
    console.info(
      `${write ? 'wrote' : 'dry run'}: matched ${result.matched}, confirmed ${result.written}`
    );
  } finally {
    await database.destroy();
  }
}

main().catch((error) => {
  console.error('[notion email-verified backfill] failed:', error);
  process.exitCode = 1;
});
