import { vi } from 'vitest';
import { Request, Response } from 'express';
import type { Knex } from 'knex';

import { EmailPreferencesController } from './EmailPreferencesController';
import { EmailOptOutRepository } from '../data_layer/EmailOptOutRepository';
import { InMemoryEmailPreferencesRepository } from '../data_layer/EmailPreferencesRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { UpdateEmailPreferencesUseCase } from '../usecases/UpdateEmailPreferencesUseCase';
import { emailHash } from '../lib/emailHash';
import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

const HOLDER = { id: 5, email: 'holder@example.com', email_verified: true };

describe('EmailPreferencesController', () => {
  let database: Knex;
  let controller: EmailPreferencesController;
  let preferences: InMemoryEmailPreferencesRepository;
  let optOuts: EmailOptOutRepository;

  beforeEach(async () => {
    database = await createUnsubscribeDatabase();
    await database('users').insert(HOLDER);
    preferences = new InMemoryEmailPreferencesRepository();
    optOuts = new EmailOptOutRepository(database);
    controller = new EmailPreferencesController(
      new UpdateEmailPreferencesUseCase(
        preferences,
        optOuts,
        new UsersRepository(database)
      )
    );
  });

  afterEach(async () => {
    await database.destroy();
  });

  function response(userId = HOLDER.id): Response {
    return {
      locals: { owner: userId },
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
  }

  describe('get', () => {
    it('returns marketingOptOut false when the user has no preference', async () => {
      const res = response();

      await controller.get({} as Request, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ marketingOptOut: false });
    });

    it('returns marketingOptOut true when the user opted out', async () => {
      await preferences.optOut(HOLDER.id);
      const res = response();

      await controller.get({} as Request, res);

      expect(res.json).toHaveBeenCalledWith({ marketingOptOut: true });
    });

    it('shows an account whose address unsubscribed by link as opted out', async () => {
      await optOuts.optOut(emailHash(HOLDER.email));
      const res = response();

      await controller.get({} as Request, res);

      expect(res.json).toHaveBeenCalledWith({ marketingOptOut: true });
    });
  });

  describe('update', () => {
    it('opts the account and its address out when marketingOptOut is true', async () => {
      const res = response();

      await controller.update(
        { body: { marketingOptOut: true } } as unknown as Request,
        res
      );

      expect(await preferences.isOptedOut(HOLDER.id)).toBe(true);
      expect(await optOuts.isOptedOut(emailHash(HOLDER.email))).toBe(true);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('opts the account and its address back in when marketingOptOut is false', async () => {
      await preferences.optOut(HOLDER.id);
      await optOuts.optOut(emailHash(HOLDER.email));
      const res = response();

      await controller.update(
        { body: { marketingOptOut: false } } as unknown as Request,
        res
      );

      expect(await preferences.isOptedOut(HOLDER.id)).toBe(false);
      expect(await optOuts.isOptedOut(emailHash(HOLDER.email))).toBe(false);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 when marketingOptOut is not a boolean', async () => {
      const res = response();

      await controller.update(
        { body: { marketingOptOut: 'yes' } } as unknown as Request,
        res
      );

      expect(res.status).toHaveBeenCalledWith(400);
    });
  });
});
