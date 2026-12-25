import type { NextFunction, Request, Response } from 'express';

import { throttlePasswordConfirmation } from './passwordConfirmThrottle';
import { PasswordLoginThrottle } from '../../lib/auth/passwordLoginThrottle';

function signedOutResponse() {
  const res = {
    locals: {},
    status: vi.fn(),
    on: vi.fn(),
  };
  return res as unknown as Response & typeof res;
}

describe('throttlePasswordConfirmation', () => {
  it('passes a signed-out request through without counting it', () => {
    const throttle = new PasswordLoginThrottle();
    const recordFailure = vi.spyOn(throttle, 'recordFailure');
    const next = vi.fn() as NextFunction;
    const res = signedOutResponse();

    throttlePasswordConfirmation(throttle)(
      { ip: '203.0.113.7' } as Request,
      res,
      next
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(recordFailure).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
