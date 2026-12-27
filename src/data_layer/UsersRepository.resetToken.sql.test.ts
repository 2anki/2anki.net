import knex from 'knex';

import hmacToken from '../lib/misc/hmacToken';
import UsersRepository from './UsersRepository';

describe('UsersRepository reset-token generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new UsersRepository(pg);

  beforeEach(() => {
    vi.stubEnv('THE_HASHING_SECRET', 'reset-token-sql-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await pg.destroy();
  });

  it('stamps an expiry when a reset token is issued', () => {
    const expiresAt = new Date('2026-07-27T12:15:00.000Z');
    const { sql, bindings } = repository
      .buildUpdateResetTokenQuery('42', 'raw-token', expiresAt)
      .toSQL();

    expect(sql).toContain('"reset_token_expires_at" = ?');
    expect(bindings).toContain(expiresAt);
  });

  it('stores a hash of the reset token, never the token itself', () => {
    const { bindings } = repository
      .buildUpdateResetTokenQuery('42', 'raw-token', new Date())
      .toSQL();

    expect(bindings).not.toContain('raw-token');
    expect(bindings).toContain(hmacToken('raw-token'));
  });

  it('looks a reset token up by its hash', () => {
    const { bindings } = repository.getByResetToken('raw-token').toSQL();

    expect(bindings).toEqual([hmacToken('raw-token'), 1]);
  });
});
