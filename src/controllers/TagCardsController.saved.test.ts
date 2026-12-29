import { vi } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../services/events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import TagCardsController from './TagCardsController';
import { TagCardsUseCase } from '../usecases/chat/TagCardsUseCase';
import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { fakeAnthropicReplying } from '../test/fakes/anthropicClient';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

function makeRes() {
  const res = {
    locals: { owner: 7, patreon: false, subscriber: true },
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

async function repoWithDeck() {
  const repo = new InMemoryChatMessagesRepository();
  await repo.insert({
    userId: 7,
    conversationId: 13,
    role: 'assistant',
    content: '```json\n[{"front":"Capital?","back":"Oslo"}]\n```',
  });
  return repo;
}

describe('TagCardsController saved field', () => {
  it('reports saved: true when the conversation holds the tagged deck', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const controller = new TagCardsController(
      new TagCardsUseCase(client, await repoWithDeck())
    );
    const req = {
      body: {
        cards: [{ front: 'Capital?', back: 'Oslo' }],
        conversationId: 13,
      },
    } as Request;
    const res = makeRes();

    await controller.tag(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tags: [['geography']], saved: true });
  });

  it('reports saved: false without a billed call when no stored deck matches the cards', async () => {
    const { client, create } = fakeAnthropicReplying('[["geography"]]');
    const controller = new TagCardsController(
      new TagCardsUseCase(client, await repoWithDeck())
    );
    const req = {
      body: { cards: [{ front: 'Other?', back: 'Card' }], conversationId: 13 },
    } as Request;
    const res = makeRes();

    await controller.tag(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      tags: [[]],
      saved: false,
      reason: 'no_matching_deck',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('leaves saved out when the request has no conversationId', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const controller = new TagCardsController(
      new TagCardsUseCase(client, await repoWithDeck())
    );
    const req = {
      body: { cards: [{ front: 'Capital?', back: 'Oslo' }] },
    } as Request;
    const res = makeRes();

    await controller.tag(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tags: [['geography']] });
  });
});
