import knex, { type Knex } from 'knex';

import { seed } from '../../seeds/01_users';
import { isOpsOwner } from './opsOwner';

describe('the local seed user', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('name');
      t.string('password');
      t.string('email');
      t.boolean('email_verified').notNullable().defaultTo(false);
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('is the ops owner, so local ops opens', async () => {
    await seed(db);

    const user = await db('users').first('email', 'email_verified');

    expect(isOpsOwner(user)).toBe(true);
  });
});
