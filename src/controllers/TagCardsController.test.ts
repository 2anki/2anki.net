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
import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

function makeRes(locals: Record<string, unknown>) {
  const res = {
    locals,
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
  return res as unknown as Response & {
    statusCode: number;
    body: unknown;
  };
}

describe('TagCardsController', () => {
  it('returns tags without any monthly cap on message history', async () => {
    const { client: anthropic } = fakeAnthropicReplying('[["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    for (let i = 0; i < 50; i++) {
      await repo.insert({
        userId: 7,
        conversationId: null,
        role: 'user',
        content: `msg ${i}`,
      });
    }
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, repo)
    );

    const req = { body: { cards: [{ front: 'q', back: 'a' }] } } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await controller.tag(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tags: [['geography']] });
    expect(aiBudgetEdge.balanceReads).toBe(1);
  });

  it('refuses a user with no credits left before Claude is called', async () => {
    const { client: anthropic, create } = fakeAnthropicReplying('[["x"]]');
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, new InMemoryChatMessagesRepository())
    );
    spendEveryCredit();

    const req = { body: { cards: [{ front: 'q', back: 'a' }] } } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await expect(controller.tag(req, res)).rejects.toBeInstanceOf(
      AiCreditsExhaustedError
    );
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(1);
    expect(res.statusCode).toBe(0);
  });

  it('rejects a request with no cards array', async () => {
    const { client: anthropic } = fakeAnthropicReplying('[]');
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, new InMemoryChatMessagesRepository())
    );

    const req = { body: {} } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await controller.tag(req, res);

    expect(res.statusCode).toBe(400);
  });
});
