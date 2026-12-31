import type express from 'express';

import type AuthenticationService from '../services/AuthenticationService';
import type UsersService from '../services/UsersService';
import UsersController from './UsersControllers';

const openLogin = async (redirect: string) => {
  const controller = new UsersController(
    {} as UsersService,
    {
      getUserFrom: vi.fn().mockResolvedValue({ id: 1, owner: 1 }),
    } as unknown as AuthenticationService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>
  );
  const res = { redirect: vi.fn() };

  await controller.checkUser(
    {
      query: { redirect },
      cookies: { token: 'session-jwt' },
    } as unknown as express.Request,
    res as unknown as express.Response
  );

  return res.redirect;
};

describe('opening /login while signed in', () => {
  it('goes to the account page when that is the return address', async () => {
    expect(await openLogin('/account')).toHaveBeenCalledWith('/account');
  });

  it('goes to /upload for an account address outside the allowlist', async () => {
    expect(await openLogin('/account/email-change')).toHaveBeenCalledWith(
      '/upload'
    );
  });
});
