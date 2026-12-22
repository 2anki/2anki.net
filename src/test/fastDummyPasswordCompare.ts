import bcrypt from 'bcryptjs';
import { vi } from 'vitest';

import { DUMMY_PASSWORD_HASH } from '../lib/auth/evenSignInCost';

type YieldingCompare = (plain: string, hash: string) => Promise<boolean>;

export function answerDummyPasswordComparesInstantly() {
  const realCompare = bcrypt.compare as YieldingCompare;
  return vi
    .spyOn(bcrypt, 'compare')
    .mockImplementation(((plain: string, hash: string) =>
      hash === DUMMY_PASSWORD_HASH
        ? Promise.resolve(false)
        : realCompare(plain, hash)) as typeof bcrypt.compare);
}
