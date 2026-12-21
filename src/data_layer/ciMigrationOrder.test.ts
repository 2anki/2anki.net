import { readdirSync } from 'node:fs';
import path from 'node:path';

import {
  MIGRATIONS_DIRECTORY,
  RUNS_AFTER_ITS_TABLE,
  emptyDatabaseMigrationSource,
  orderForEmptyDatabase,
} from './ciMigrationOrder';

const ON_DISK = readdirSync(MIGRATIONS_DIRECTORY)
  .filter((name) => name.endsWith('.js'))
  .sort();

describe('orderForEmptyDatabase', () => {
  it('runs each early alter right after the migration that creates its table', () => {
    const ordered = orderForEmptyDatabase(
      [
        '1_users.js',
        '2_alter_subscriptions.js',
        '3_other.js',
        '4_create_subscriptions.js',
        '5_last.js',
      ],
      new Map([['2_alter_subscriptions.js', '4_create_subscriptions.js']])
    );

    expect(ordered).toEqual([
      '1_users.js',
      '3_other.js',
      '4_create_subscriptions.js',
      '2_alter_subscriptions.js',
      '5_last.js',
    ]);
  });

  it('refuses when the creating migration is missing, so a rename cannot silently reorder', () => {
    expect(() =>
      orderForEmptyDatabase(
        ['1_alter.js', '2_other.js'],
        new Map([['1_alter.js', '9_create.js']])
      )
    ).toThrow('9_create.js');
  });

  it('keeps every repo migration exactly once', () => {
    const ordered = orderForEmptyDatabase(ON_DISK, RUNS_AFTER_ITS_TABLE);

    expect([...ordered].sort()).toEqual(ON_DISK);
  });

  it.each([...RUNS_AFTER_ITS_TABLE])(
    'still needs %s moved after %s: both exist and the alter sorts first',
    (alter, creator) => {
      expect(ON_DISK).toContain(alter);
      expect(ON_DISK).toContain(creator);
      expect(ON_DISK.indexOf(alter)).toBeLessThan(ON_DISK.indexOf(creator));
    }
  );

  it('changes nothing for the other migrations', () => {
    const ordered = orderForEmptyDatabase(ON_DISK, RUNS_AFTER_ITS_TABLE);
    const moved = new Set(RUNS_AFTER_ITS_TABLE.keys());

    expect(ordered.filter((name) => !moved.has(name))).toEqual(
      ON_DISK.filter((name) => !moved.has(name))
    );
  });
});

describe('emptyDatabaseMigrationSource', () => {
  it('lists the repo migrations in empty-database order under their file names', async () => {
    const source = emptyDatabaseMigrationSource();

    const listed = await source.getMigrations([]);

    expect(listed).toEqual(
      orderForEmptyDatabase(ON_DISK, RUNS_AFTER_ITS_TABLE)
    );
    expect(listed.map((name) => source.getMigrationName(name))).toEqual(listed);
  });

  it('loads a migration module with up and down', async () => {
    const source = emptyDatabaseMigrationSource();
    const [first] = await source.getMigrations([]);

    const migration = await source.getMigration(first);

    expect(typeof migration.up).toBe('function');
    expect(typeof migration.down).toBe('function');
  });

  it('reads the migrations folder at the repo root', () => {
    expect(MIGRATIONS_DIRECTORY).toBe(
      path.resolve(__dirname, '..', '..', 'migrations')
    );
  });
});
