import { getDatabase } from '../../src/data_layer';
import UsersRepository from '../../src/data_layer/UsersRepository';
import { isDisposableEmail } from '../../src/lib/User/disposableEmail/isDisposableEmail';
import { backfillDisposableEmail } from './backfill';

const BATCH_SIZE = 500;

const USAGE = [
  'Usage: npx tsx --env-file=.env scripts/disposable-email/run-backfill.ts [--write]',
  '',
  'Screens every account not yet flagged with the domain list and the mail host',
  'signal, the same check a password or magic-link sign-up gets, and prints how',
  'many it would flag. Nothing is written without --write. It prints counts only.',
].join('\n');

async function main() {
  if (process.argv.includes('--help')) {
    console.info(USAGE);
    return;
  }
  const write = process.argv.includes('--write');
  const database = getDatabase();
  try {
    const result = await backfillDisposableEmail(
      new UsersRepository(database),
      {
        write,
        batchSize: BATCH_SIZE,
        screen: (email) => isDisposableEmail(email),
      }
    );
    console.info(
      `${write ? 'wrote' : 'dry run'}: scanned ${result.scanned}, matched ${result.flagged}, flagged ${result.written}`
    );
  } finally {
    await database.destroy();
  }
}

main().catch((error) => {
  console.error('[disposable-email backfill] failed:', error);
  process.exitCode = 1;
});
