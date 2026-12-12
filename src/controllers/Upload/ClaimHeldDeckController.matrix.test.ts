import { vi } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

import { InMemoryHeldDeckRepository } from '../../data_layer/HeldDeckRepository';
import {
  ClaimHeldDeckUseCase,
  planHoldKey,
  type HeldDeckConverter,
} from '../../usecases/uploads/ClaimHeldDeckUseCase';
import { ClaimHeldDeckController } from './ClaimHeldDeckController';
import type {
  PopulationSkips,
  VisitorPopulation,
} from '../../test/visitorPopulations';
import {
  VISITOR_OWNER,
  eachVisitor,
  type ServerVisitorState,
} from '../../test/visitorStates';

const NEXT_WEEK = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

function buildResponse(state: ServerVisitorState) {
  const captured: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    locals: { ...state.locals },
    status: vi.fn((code: number) => {
      captured.status = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      captured.body = body;
      return res;
    }),
    send: vi.fn(() => res),
  } as unknown as Response;
  return { res, captured };
}

async function controllerWithPlanHold() {
  const repository = new InMemoryHeldDeckRepository();
  await repository.insert({
    storageKey: 'held/plan.html',
    anonId: planHoldKey(String(VISITOR_OWNER)),
    filename: 'notes.html',
    cardCount: 42,
    cardsHeldBack: 300,
    expiresAt: NEXT_WEEK,
  });
  const converter: HeldDeckConverter = {
    convertHeldFileForOwner: vi.fn().mockResolvedValue({
      downloadKey: 'full-deck.apkg',
      cardCount: 342,
      cardsHeldBack: 0,
      deckName: 'notes',
    }),
    convertHeldCardListForOwner: vi.fn(),
  };
  const useCase = new ClaimHeldDeckUseCase(
    repository,
    { getFileContents: vi.fn().mockResolvedValue({ Body: Buffer.from('x') }) },
    converter
  );
  return new ClaimHeldDeckController(useCase);
}

const PAID_FOR: ReadonlySet<VisitorPopulation> = new Set([
  'pro',
  'pass',
  'ios-subscriber',
  'auto-sync',
  'lifetime',
]);

const request = { cookies: {} } as unknown as Request;

const SKIPS: PopulationSkips = {
  'signed-out':
    'unreachable: RequireAuthentication on /api/upload/claim refuses a request with no session',
};

describe('ClaimHeldDeckController plan hold, per visitor', () => {
  eachVisitor(SKIPS)(
    'shows the held deck to %s only once they pay',
    async (_name, state) => {
      const controller = await controllerWithPlanHold();
      const { res, captured } = buildResponse(state);

      await controller.check(request, res);

      if (PAID_FOR.has(state.population)) {
        expect(captured).toEqual({
          status: 200,
          body: { cardCount: 42, cardsHeldBack: 300 },
        });
      } else {
        expect(captured.status).toBe(204);
      }
    }
  );

  eachVisitor(SKIPS)(
    'builds the full deck for %s only once they pay',
    async (_name, state) => {
      const controller = await controllerWithPlanHold();
      const { res, captured } = buildResponse(state);

      await controller.claim(request, res);

      if (PAID_FOR.has(state.population)) {
        expect(captured.status).toBe(200);
        expect(captured.body).toMatchObject({
          downloadKey: 'full-deck.apkg',
          cardCount: 342,
          kind: 'plan',
        });
      } else {
        expect(captured).toEqual({
          status: 404,
          body: { code: 'no_held_deck' },
        });
      }
    }
  );
});
