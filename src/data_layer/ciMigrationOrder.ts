import { readdir } from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

export const MIGRATIONS_DIRECTORY = path.resolve(
  __dirname,
  '..',
  '..',
  'migrations'
);

export const RUNS_AFTER_ITS_TABLE: ReadonlyMap<string, string> = new Map([
  [
    '20240510202957_subscriptions_add_link_email.js',
    '20241009123057_subscriptions.js',
  ],
  [
    '20260605000001_add_recovery_url_to_abandoned_checkout_recovery_emails.js',
    '20260611000000_add_abandoned_checkout_recovery_emails.js',
  ],
]);

export function orderForEmptyDatabase(
  names: readonly string[],
  runsAfter: ReadonlyMap<string, string>
): string[] {
  const ordered = names.filter((name) => !runsAfter.has(name));
  for (const name of names.filter((candidate) => runsAfter.has(candidate))) {
    const creator = runsAfter.get(name) ?? '';
    const creatorIndex = ordered.indexOf(creator);
    if (creatorIndex === -1) {
      throw new Error(
        `Cannot order ${name} for an empty database: ${creator} is missing`
      );
    }
    ordered.splice(creatorIndex + 1, 0, name);
  }
  return ordered;
}

export function emptyDatabaseMigrationSource(): Knex.MigrationSource<string> {
  return {
    getMigrations: async () => {
      const files = await readdir(MIGRATIONS_DIRECTORY);
      const migrations = files.filter((name) => name.endsWith('.js')).sort();
      return orderForEmptyDatabase(migrations, RUNS_AFTER_ITS_TABLE);
    },
    getMigrationName: (name) => name,
    getMigration: async (name): Promise<Knex.Migration> =>
      import(path.join(MIGRATIONS_DIRECTORY, name)),
  };
}
