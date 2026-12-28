import Knex from 'knex';

import { createJobCancelReader } from './createJobCancelReader';

const knex = Knex({
  client: 'better-sqlite3',
  connection: { filename: ':memory:' },
  useNullAsDefault: true,
});

beforeAll(async () => {
  await knex.schema.createTable('jobs', (table) => {
    table.increments('id').primary();
    table.string('object_id').notNullable();
    table.string('owner').notNullable();
    table.string('status');
  });
});

afterAll(() => knex.destroy());

afterEach(() => knex('jobs').del());

describe('createJobCancelReader', () => {
  const wasCancelled = createJobCancelReader(knex);

  it('reads a job whose row is still there as running', async () => {
    await knex('jobs').insert({
      object_id: 'job-1',
      owner: '42',
      status: 'claude:chunk:1:4',
    });

    await expect(
      wasCancelled({ objectId: 'job-1', owner: '42', jobRowId: null })
    ).resolves.toBe(false);
  });

  it('reads a job whose row Cancel deleted as cancelled', async () => {
    await expect(
      wasCancelled({ objectId: 'job-1', owner: '42', jobRowId: null })
    ).resolves.toBe(true);
  });

  it('does not read another account’s job of the same id as this one', async () => {
    await knex('jobs').insert({
      object_id: 'job-1',
      owner: '7',
      status: 'started',
    });

    await expect(
      wasCancelled({ objectId: 'job-1', owner: '42', jobRowId: null })
    ).resolves.toBe(true);
  });
});
