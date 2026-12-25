import type { NextFunction, Request, Response } from 'express';

import { throttlePasswordConfirmation } from './passwordConfirmThrottle';
import {
  NETWORK_FAILURE_LIMIT,
  PasswordLoginThrottle,
} from '../../lib/auth/passwordLoginThrottle';

const IP = '203.0.113.7';

function responseFor(owner?: number) {
  const res = {
    locals: owner == null ? {} : { owner },
    statusCode: 401,
    status: vi.fn(),
    set: vi.fn(),
    on: vi.fn(),
  };
  return res as unknown as Response & typeof res;
}

describe('throttlePasswordConfirmation', () => {
  it('does not count signed-out requests toward the limit', () => {
    const middleware = throttlePasswordConfirmation(
      new PasswordLoginThrottle()
    );
    for (let attempt = 0; attempt < NETWORK_FAILURE_LIMIT; attempt += 1) {
      middleware({ ip: IP } as Request, responseFor(), vi.fn() as NextFunction);
    }

    const next = vi.fn() as NextFunction;
    const signedIn = responseFor(1);
    middleware({ ip: IP } as Request, signedIn, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(signedIn.status).not.toHaveBeenCalled();
  });
});
