import bcrypt from 'bcryptjs';

import AuthenticationService from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { retiredPassword } from '../User/retiredPassword';
import {
  DUMMY_PASSWORD_HASH,
  failedSignInComparesAStoredHash,
} from './evenSignInCost';

const earlierHash = bcrypt.hashSync('the earlier password', 4);

describe('DUMMY_PASSWORD_HASH', () => {
  it('costs what a stored password costs to compare', async () => {
    const auth = new AuthenticationService(
      {} as TokenRepository,
      {} as UsersRepository
    );

    expect(bcrypt.getRounds(DUMMY_PASSWORD_HASH)).toBe(
      bcrypt.getRounds(await auth.getHashPassword('any password at all'))
    );
  });

  it('is a hash bcrypt compares against rather than rejects', () => {
    expect(DUMMY_PASSWORD_HASH).toHaveLength(60);
    expect(bcrypt.compareSync('12345678', DUMMY_PASSWORD_HASH)).toBe(false);
  });
});

describe('failedSignInComparesAStoredHash', () => {
  it.each([
    ['a bcrypt hash', earlierHash, true],
    [
      'a retired password with an earlier hash',
      retiredPassword(earlierHash),
      false,
    ],
    ['a retired password with nothing before it', retiredPassword(null), false],
    ['a legacy Google placeholder', 'google-account-without-a-password', false],
    [
      'a bcrypt salt with a damaged checksum',
      `${earlierHash.slice(0, 29)}${'!'.repeat(31)}`,
      true,
    ],
    ['an empty password', '', false],
    ['a missing password', null, false],
  ])('reads %s', (_label, stored, expected) => {
    expect(failedSignInComparesAStoredHash(stored)).toBe(expected);
  });
});
