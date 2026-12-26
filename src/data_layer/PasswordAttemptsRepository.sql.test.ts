import knex from 'knex';
import { PasswordAttemptsRepository } from './PasswordAttemptsRepository';

const db = knex({ client: 'pg' });
const repo = new PasswordAttemptsRepository(db);
const CUTOFF = new Date('2026-12-25T09:00:00.000Z');

afterAll(async () => {
  await db.destroy();
});

describe('PasswordAttemptsRepository generated SQL', () => {
  it('prunes at most 100 expired attempts, oldest first', () => {
    const { sql, bindings } = repo.buildPruneQuery(CUTOFF).toSQL().toNative();

    expect(sql).toBe(
      'delete from "password_attempts" where "id" in (select "id" from "password_attempts" where "created_at" <= $1 order by "created_at" asc limit $2)'
    );
    expect(bindings).toEqual([CUTOFF, 100]);
  });
});
