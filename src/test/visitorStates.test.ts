import type { Response } from 'express';

import { applyUserLocals } from '../routes/middleware/configureUserLocal';
import { InMemoryUserPassRepository } from '../data_layer/UserPassRepository';
import { isPaying } from '../lib/isPaying';
import { hasAnkifyAccess } from '../lib/ankify/access';
import { isDisposableEmailDomain } from '../lib/User/disposableEmail/isDisposableEmail';
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  UntypedSkipError,
  VISITOR_CALLERS,
  VISITOR_POPULATIONS,
  coverAxis,
  coveredPopulations,
  type PopulationSkips,
  type VisitorPopulation,
} from './visitorPopulations';
import {
  SERVER_VISITOR_STATES,
  VISITOR_AUTO_SYNC_PRODUCT_ID,
  eachVisitor,
  type ServerVisitorState,
} from './visitorStates';
import { UNTYPED_SKIPS } from './visitorSkipRuleCases';

const NOW = new Date('2026-12-11T12:00:00Z');

const signedInStates = Object.values(SERVER_VISITOR_STATES).filter(
  (state) => state.user != null
);

async function localsFromMiddleware(state: ServerVisitorState) {
  const user = state.user!;
  const passRepo = new InMemoryUserPassRepository();
  if (state.activePass != null) {
    passRepo.seed({ user_id: user.owner, ...state.activePass });
  }
  const authService = {
    getSubscriptionState: async () => ({
      isSubscriber: state.stripeSubscriber,
      subscriptionInfo: null,
    }),
    holdsUnprovenPlan: async () => false,
  } as never;
  const res = { locals: {} } as Response;
  await applyUserLocals(
    res,
    user as never,
    authService,
    {} as never,
    NOW,
    passRepo
  );
  return res.locals;
}

const PAYING: ReadonlySet<VisitorPopulation> = new Set([
  'pro',
  'pass',
  'ios-subscriber',
  'auto-sync',
  'lifetime',
]);

const ANKIFY: ReadonlySet<VisitorPopulation> = new Set([
  'comp',
  'auto-sync',
  'lifetime',
]);

describe('server visitor states', () => {
  it('has one shape per population, keyed by its own population', () => {
    expect(Object.keys(SERVER_VISITOR_STATES)).toEqual([
      ...VISITOR_POPULATIONS,
    ]);
    for (const [key, state] of Object.entries(SERVER_VISITOR_STATES)) {
      expect(state.population).toBe(key);
    }
  });

  it.each(signedInStates.map((state) => [state.name, state] as const))(
    'gives %s the res.locals the session middleware builds',
    async (_name, state) => {
      const locals = await localsFromMiddleware(state);
      expect(locals).toEqual({
        ...state.locals,
        chat_consent_at: null,
        ai_provider: null,
        subscriptionInfo: null,
        ...(state.stripeSubscriber
          ? {}
          : {
              semesterRenewalOpen: false,
              semesterRenewalNeedsConfirmedEmail: false,
            }),
      });
    }
  );

  it.each([...VISITOR_POPULATIONS])(
    'reads %s as paying exactly when the paid gate says so',
    (population) => {
      expect(isPaying(SERVER_VISITOR_STATES[population].locals)).toBe(
        PAYING.has(population)
      );
    }
  );

  it.each([...VISITOR_POPULATIONS])(
    'gives %s Ankify access exactly when the Ankify gate says so',
    (population) => {
      const state = SERVER_VISITOR_STATES[population];
      expect(
        hasAnkifyAccess(
          state.user,
          state.subscriptions,
          VISITOR_AUTO_SYNC_PRODUCT_ID
        )
      ).toBe(ANKIFY.has(population));
    }
  );

  it('puts the throwaway visitor on a blocked domain and nobody else', () => {
    const throwaway = signedInStates.filter((state) =>
      isDisposableEmailDomain(state.user!.email)
    );
    expect(throwaway.map((state) => state.population)).toEqual([
      'throwaway-email',
    ]);
    expect(SERVER_VISITOR_STATES['throwaway-email'].user).toMatchObject({
      disposable_email: true,
    });
  });

  it('has only the over-limit visitor at the monthly card limit', () => {
    const atLimit = Object.values(SERVER_VISITOR_STATES).filter(
      (state) => state.cardsUsedThisMonth >= MONTHLY_CARD_LIMIT
    );
    expect(atLimit.map((state) => state.population)).toEqual([
      'free-over-limit',
    ]);
  });
});

describe('eachVisitor over every population', () => {
  const seen: VisitorPopulation[] = [];

  eachVisitor()('runs the body for %s', (_name, state) => {
    seen.push(state.population);
    expect(SERVER_VISITOR_STATES[state.population]).toBe(state);
  });

  it('ran the body once per population, in list order', () => {
    expect(seen).toEqual([...VISITOR_POPULATIONS]);
  });
});

describe('eachVisitor with a typed skip', () => {
  const seen: VisitorPopulation[] = [];

  eachVisitor({
    'signed-out': 'unreachable: the route requires a session',
  })('runs the body for %s', (_name, state) => {
    seen.push(state.population);
    expect(state.user).not.toBeNull();
  });

  it('ran every population but the skipped one', () => {
    expect(seen).toEqual(
      VISITOR_POPULATIONS.filter((population) => population !== 'signed-out')
    );
  });
});

describe('eachVisitor body', () => {
  eachVisitor({
    'signed-out': 'unreachable: kept to one case here',
    'free-over-limit': 'unreachable: kept to one case here',
    'throwaway-email': 'unreachable: kept to one case here',
    comp: 'unreachable: kept to one case here',
    pro: 'unreachable: kept to one case here',
    pass: 'unreachable: kept to one case here',
    'ios-subscriber': 'unreachable: kept to one case here',
    'auto-sync': 'unreachable: kept to one case here',
    lifetime: 'unreachable: kept to one case here',
    ops: 'unreachable: kept to one case here',
  })('expects at least one assertion from %s', () => {
    expect(expect.getState().isExpectingAssertions).toBe(true);
  });
});

describe('typed skips', () => {
  it.each(UNTYPED_SKIPS)('refuses a skip with %s', (_label, makeSkip) => {
    expect(() => eachVisitor(makeSkip() as PopulationSkips)).toThrow(
      UntypedSkipError
    );
  });

  it('refuses skipping every population', () => {
    const skipAll = Object.fromEntries(
      VISITOR_POPULATIONS.map((population) => [
        population,
        'unreachable: nobody reaches this code',
      ])
    ) as PopulationSkips;
    expect(() => coveredPopulations(skipAll)).toThrow(UntypedSkipError);
  });

  it('applies the same rule to the caller and source axes', () => {
    expect(
      coverAxis(VISITOR_CALLERS, {
        ios: 'unreachable: the app never calls this route',
      })
    ).toEqual(['web', 'mcp']);
  });
});
