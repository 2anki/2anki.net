import { vi } from 'vitest';
import { Request, Response } from 'express';
import knex, { type Knex } from 'knex';

import ChatConsentController from './ChatConsentController';
import { createSetChatConsentUseCase } from '../usecases/chat/SetChatConsentUseCase';
import { chatConsentForChosenProvider } from '../lib/claude/providers/chatConsent';

function buildRes(owner = 1): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    sendStatus: vi.fn().mockReturnThis(),
    locals: { owner },
  } as unknown as Response;
}

function buildReq(body?: unknown): Request {
  return { body } as unknown as Request;
}

async function createUsersDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.timestamp('chat_consent_at').nullable();
    t.text('chat_consent_provider').nullable();
    t.text('ai_provider').nullable();
  });
  return database;
}

describe('ChatConsentController.recordConsent', () => {
  let database: Knex;
  let controller: ChatConsentController;

  beforeEach(async () => {
    database = await createUsersDatabase();
    controller = new ChatConsentController(
      createSetChatConsentUseCase(database)
    );
  });

  afterEach(async () => {
    await database.destroy();
  });

  async function storedUser(id: number) {
    return database('users').where({ id }).first();
  }

  it.each([
    ['no body', undefined],
    ['an empty body', {}],
    ['a null provider', { provider: null }],
  ])('records anthropic for %s and returns 204', async (_label, body) => {
    await database('users').insert({ id: 7, ai_provider: null });
    const res = buildRes(7);

    await controller.recordConsent(buildReq(body), res);

    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect((await storedUser(7)).chat_consent_provider).toBe('anthropic');
  });

  it('records the provider named in the body', async () => {
    await database('users').insert({ id: 8, ai_provider: 'openai' });
    const res = buildRes(8);

    await controller.recordConsent(buildReq({ provider: 'openai' }), res);

    expect(res.sendStatus).toHaveBeenCalledWith(204);
    const user = await storedUser(8);
    expect(user.chat_consent_provider).toBe('openai');
    expect(chatConsentForChosenProvider(user)).not.toBeNull();
  });

  it.each([['not-a-provider'], ['toString'], [42], ['']])(
    'refuses %s with 400 and records nothing',
    async (provider) => {
      await database('users').insert({ id: 9, ai_provider: null });
      const res = buildRes(9);

      await controller.recordConsent(buildReq({ provider }), res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_provider' });
      expect(res.sendStatus).not.toHaveBeenCalled();
      expect((await storedUser(9)).chat_consent_at).toBeNull();
    }
  );

  it('does not count a body-less consent for a user whose chosen provider is openai', async () => {
    await database('users').insert({ id: 10, ai_provider: 'openai' });
    const res = buildRes(10);

    await controller.recordConsent(buildReq(undefined), res);

    const user = await storedUser(10);
    expect(user.chat_consent_provider).toBe('anthropic');
    expect(chatConsentForChosenProvider(user)).toBeNull();
  });

  it('propagates use case errors', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('DB down'));
    const failing = new ChatConsentController({ execute } as never);
    await expect(
      failing.recordConsent(buildReq(undefined), buildRes(3))
    ).rejects.toThrow('DB down');
  });
});
