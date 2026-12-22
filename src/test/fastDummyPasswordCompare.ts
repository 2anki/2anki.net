import bcrypt from 'bcryptjs';
import { vi } from 'vitest';

import { DUMMY_PASSWORD_HASH } from '../lib/auth/evenSignInCost';

export function answerDummyPasswordComparesInstantly() {
  const realCompare = bcrypt.compareSync;
  return vi
    .spyOn(bcrypt, 'compareSync')
    .mockImplementation((plain, hash) =>
      hash === DUMMY_PASSWORD_HASH ? false : realCompare(plain, hash)
    );
}
