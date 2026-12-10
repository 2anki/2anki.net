import knex from 'knex';

import UsersRepository from './UsersRepository';

const db = knex({ client: 'pg' });
const repo = new UsersRepository(db);

afterAll(async () => {
  await db.destroy();
});

describe('UsersRepository throwaway-email backfill SQL', () => {
  it('pages through unflagged accounts in id order', () => {
    const { sql, bindings } = repo
      .buildUnflaggedAccountsPageQuery(40, 500)
      .toSQL()
      .toNative();

    expect(sql).toBe(
      'select "id", "email" from "users" where "id" > $1 and "disposable_email" = $2 order by "id" asc limit $3'
    );
    expect(bindings).toEqual([40, false, 500]);
  });

  it('flags only the given accounts that are not flagged yet', () => {
    const { sql, bindings } = repo
      .buildFlagDisposableEmailQuery([3, 7])
      .toSQL()
      .toNative();

    expect(sql).toBe(
      'update "users" set "disposable_email" = $1 where "id" in ($2, $3) and "disposable_email" = $4'
    );
    expect(bindings).toEqual([true, 3, 7, false]);
  });

  it('writes the flag for one account', () => {
    const { sql, bindings } = repo
      .setDisposableEmail(9, true)
      .toSQL()
      .toNative();

    expect(sql).toBe(
      'update "users" set "disposable_email" = $1 where "id" = $2'
    );
    expect(bindings).toEqual([true, 9]);
  });
});
