import { vi } from 'vitest';
import { Request, Response } from 'express';
import type { Knex } from 'knex';

import { UnsubscribeController } from './UnsubscribeController';
import { createUnsubscribeByTokenUseCase } from '../usecases/email/createUnsubscribeByTokenUseCase';
import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

function request(uid: string): Request {
  return { query: { uid } } as unknown as Request;
}

function response(): Response {
  return {
    redirect: vi.fn(),
    sendStatus: vi.fn(),
  } as unknown as Response;
}

describe('UnsubscribeController', () => {
  let database: Knex;
  let controller: UnsubscribeController;
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    await database('abandoned_checkout_recovery_emails').insert({
      session_id: 'cs_guest',
      user_email: 'guest@example.com',
      token: 'guest-tok',
    });
    controller = new UnsubscribeController(
      createUnsubscribeByTokenUseCase(database)
    );
    info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  it('logs a link unsubscribe with whether the recipient has an account', async () => {
    await controller.openLink(request('guest-tok'), response());

    expect(info).toHaveBeenCalledWith('email.unsubscribed', {
      via: 'link',
      has_account: false,
    });
  });

  it('logs a one-click unsubscribe apart from a link click', async () => {
    await controller.oneClick(request('guest-tok'), response());

    expect(info).toHaveBeenCalledWith('email.unsubscribed', {
      via: 'one_click',
      has_account: false,
    });
  });

  it('logs a link that matched no email', async () => {
    await controller.openLink(request('ghost'), response());

    expect(info).toHaveBeenCalledWith('email.unsubscribe.invalid_link', {
      via: 'link',
    });
  });
});
