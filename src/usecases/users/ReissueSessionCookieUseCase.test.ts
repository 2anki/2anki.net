import { vi } from 'vitest';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';

import AuthenticationService from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { ReissueSessionCookieUseCase } from './ReissueSessionCookieUseCase';

const SECRET = 'reissue-cookie-test-secret';
const OWNER = 7;

let database: Knex;
let useCase: ReissueSessionCookieUseCase;

beforeAll(() => {
  process.env.SECRET = SECRET;
});

beforeEach(async () => {
  database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('access_tokens', (t) => {
    t.integer('owner').notNullable();
    t.text('token').notNullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  useCase = new ReissueSessionCookieUseCase(
    () =>
      new AuthenticationService(
        new TokenRepository(database),
        new UsersRepository(database)
      )
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await database.destroy();
});

describe('ReissueSessionCookieUseCase', () => {
  it('returns the expiry of a stored live session', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = jwt.sign({ userId: OWNER, exp }, SECRET);
    await database('access_tokens').insert({ owner: OWNER, token });

    await expect(useCase.execute(token)).resolves.toEqual(new Date(exp * 1000));
  });

  it('returns null for a token signed with another secret', async () => {
    const token = jwt.sign({ userId: OWNER }, 'not-the-secret', {
      expiresIn: '1h',
    });
    await database('access_tokens').insert({ owner: OWNER, token });

    await expect(useCase.execute(token)).resolves.toBeNull();
  });

  it('returns null and logs only the error class when the lookup fails', async () => {
    const token = jwt.sign({ userId: OWNER }, SECRET, { expiresIn: '1h' });
    await database.destroy();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(useCase.execute(token)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('[session-cookie] not re-issued', {
      errorClass: 'Error',
    });
  });

  it('returns null when the session lookup cannot be built', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unbuildable = new ReissueSessionCookieUseCase(() => {
      throw new TypeError('no database');
    });

    await expect(unbuildable.execute('any-token')).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('[session-cookie] not re-issued', {
      errorClass: 'TypeError',
    });
  });
});
