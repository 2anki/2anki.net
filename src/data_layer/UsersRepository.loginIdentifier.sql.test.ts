import knex from 'knex';

import UsersRepository from './UsersRepository';

describe('UsersRepository folded login identifier generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new UsersRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('folds the trimmed identifier with the same LOWER the email lookup uses', () => {
    const { sql, bindings } = repository
      .buildFoldedLoginIdentifierQuery('  V\u0130ctim@Example.com ')
      .toSQL();

    expect(sql).toBe('select LOWER(?) AS folded_identifier limit ?');
    expect(bindings).toEqual(['V\u0130ctim@Example.com', 1]);
  });

  it('binds the identifier exactly as getByEmail does', () => {
    const identifier = '  Old Learner ';
    const lookup = repository.getByEmail(identifier).toSQL();
    const fold = repository.buildFoldedLoginIdentifierQuery(identifier).toSQL();

    expect(fold.bindings[0]).toBe(lookup.bindings[0]);
    expect(lookup.sql).toContain('LOWER(TRIM(email)) = LOWER(?)');
  });
});
