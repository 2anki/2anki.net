import { types } from 'node:util';
import { it } from 'vitest';

import type {
  PopulationSkips,
  VisitorPopulation,
} from '@server/test/visitorPopulations';
import type { PricingEntitlement } from '../pages/PricingPage/components/OwnedPlanNotice';

export type { PopulationSkips, VisitorPopulation };

export interface VisitorState {
  population: VisitorPopulation;
  name: string;
  isLoggedIn: boolean;
  userLocals: unknown;
  cardUsage: {
    cards_used: number;
    cards_limit: number;
    unlimited: boolean;
    loading: boolean;
  } | null;
  entitlement?: PricingEntitlement;
}

const FAR_FUTURE = '2999-01-01T00:00:00.000Z';
const OWNER = 7;

interface SignedInExtras {
  user?: Record<string, unknown>;
  features?: Record<string, unknown>;
  autoSyncActive?: boolean;
}

function signedIn(
  population: VisitorPopulation,
  name: string,
  locals: PricingEntitlement,
  cardUsage: NonNullable<VisitorState['cardUsage']>,
  extras: SignedInExtras = {}
): VisitorState {
  return {
    population,
    name,
    isLoggedIn: true,
    userLocals: {
      user: {
        id: OWNER,
        patreon: locals.patreon,
        disposable_email: false,
        ...extras.user,
      },
      locals: { owner: OWNER, ...locals },
      features: { ...extras.features },
      autoSyncActive: extras.autoSyncActive === true,
    },
    cardUsage,
    entitlement: locals,
  };
}

const FREE_USAGE = {
  cards_used: 10,
  cards_limit: 100,
  unlimited: false,
  loading: false,
};
const OVER_LIMIT_USAGE = { ...FREE_USAGE, cards_used: 100 };
const UNLIMITED_USAGE = { ...FREE_USAGE, unlimited: true };
const FREE_LOCALS = { subscriber: false, patreon: false, planSource: null };

export const VISITOR_STATE_BY_POPULATION: Readonly<
  Record<VisitorPopulation, VisitorState>
> = {
  'signed-out': {
    population: 'signed-out',
    name: 'a signed-out visitor',
    isLoggedIn: false,
    userLocals: { features: {} },
    cardUsage: null,
  },
  free: signedIn('free', 'a signed-in free visitor', FREE_LOCALS, FREE_USAGE),
  'free-over-limit': signedIn(
    'free-over-limit',
    'a free visitor over the monthly limit',
    FREE_LOCALS,
    OVER_LIMIT_USAGE
  ),
  'throwaway-email': signedIn(
    'throwaway-email',
    'a free visitor on a throwaway email',
    FREE_LOCALS,
    FREE_USAGE,
    { user: { disposable_email: true } }
  ),
  comp: signedIn('comp', 'a comped Ankify visitor', FREE_LOCALS, FREE_USAGE, {
    autoSyncActive: true,
  }),
  pro: signedIn(
    'pro',
    'a Pro subscriber',
    { subscriber: true, patreon: false, planSource: 'stripe' },
    UNLIMITED_USAGE
  ),
  pass: signedIn(
    'pass',
    'a pass holder',
    {
      subscriber: true,
      patreon: false,
      passKind: '120d',
      passExpiresAt: FAR_FUTURE,
      planSource: null,
    },
    UNLIMITED_USAGE
  ),
  'ios-subscriber': signedIn(
    'ios-subscriber',
    'an iOS app subscriber',
    {
      subscriber: true,
      patreon: false,
      passKind: 'unlimited',
      passExpiresAt: FAR_FUTURE,
      planSource: 'apple',
    },
    UNLIMITED_USAGE
  ),
  'auto-sync': signedIn(
    'auto-sync',
    'an Auto Sync subscriber',
    { subscriber: true, patreon: false, planSource: 'stripe' },
    UNLIMITED_USAGE,
    { autoSyncActive: true }
  ),
  lifetime: signedIn(
    'lifetime',
    'a lifetime member',
    { subscriber: false, patreon: true, planSource: 'lifetime' },
    UNLIMITED_USAGE,
    { autoSyncActive: true }
  ),
  ops: signedIn(
    'ops',
    'an ops user on a free account',
    FREE_LOCALS,
    FREE_USAGE,
    { features: { ops: true } }
  ),
};

export const VISITOR_STATES: ReadonlyArray<VisitorState> = Object.values(
  VISITOR_STATE_BY_POPULATION
);

export const ARRIVALS = [
  ['a direct visit', ''],
  ['an MCP referral', '?ref=mcp'],
] as const;

const SKIP_PREFIX = 'unreachable: ';
const MIN_REASON_WORDS = 3;

export class UntypedSkipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UntypedSkipError';
  }
}

function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== 'object' || types.isProxy(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertTypedReason(skip: object, key: string | symbol) {
  const descriptor = Object.getOwnPropertyDescriptor(skip, key);
  if (
    typeof key !== 'string' ||
    descriptor == null ||
    descriptor.enumerable !== true ||
    !('value' in descriptor)
  ) {
    throw new UntypedSkipError(
      'a skip must be a plain object of enumerable string keys'
    );
  }
  const reason: unknown = descriptor.value;
  const words =
    typeof reason === 'string' && reason.startsWith(SKIP_PREFIX)
      ? reason.slice(SKIP_PREFIX.length).trim().split(/\s+/).filter(Boolean)
      : [];
  if (words.length < MIN_REASON_WORDS) {
    throw new UntypedSkipError(
      `skip for "${key}" needs "${SKIP_PREFIX}<why, at least ${MIN_REASON_WORDS} words>"`
    );
  }
}

function typedSkipKeys(skip: unknown): Set<string> {
  if (!isPlainObject(skip)) {
    throw new UntypedSkipError('a skip must be a plain object');
  }
  const skipped = new Set<string>();
  for (const key of Reflect.ownKeys(skip)) {
    assertTypedReason(skip, key);
    const population = String(key);
    if (!Object.hasOwn(VISITOR_STATE_BY_POPULATION, population)) {
      throw new UntypedSkipError(
        `skip names "${population}", not a population`
      );
    }
    skipped.add(population);
  }
  return skipped;
}

export function coveredVisitorStates(
  skip: PopulationSkips = {}
): VisitorState[] {
  const skipped = typedSkipKeys(skip);
  const covered = VISITOR_STATES.filter(
    (state) => !skipped.has(state.population)
  );
  if (covered.length === 0) {
    throw new UntypedSkipError('every population is skipped');
  }
  return covered;
}

export type VisitorCaseBody = (
  visitor: string,
  arrival: string,
  query: string,
  state: VisitorState
) => unknown;

export function eachVisitor(skip: PopulationSkips = {}) {
  const covered = coveredVisitorStates(skip);
  const cases = ARRIVALS.flatMap(([arrival, query]) =>
    covered.map((state) => [state.name, arrival, query, state] as const)
  );
  return (title: string, body: VisitorCaseBody) => {
    it.each(cases)(title, async (visitor, arrival, query, state) => {
      expect.hasAssertions();
      await body(visitor, arrival, query, state);
    });
  };
}
