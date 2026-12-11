import type { PricingEntitlement } from '../pages/PricingPage/components/OwnedPlanNotice';

export interface VisitorState {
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

function signedIn(
  name: string,
  locals: PricingEntitlement,
  cardUsage: NonNullable<VisitorState['cardUsage']>,
  extra: Record<string, unknown> = {}
): VisitorState {
  return {
    name,
    isLoggedIn: true,
    userLocals: {
      user: { id: 7 },
      locals: { owner: 7, ...locals },
      features: {},
      ...extra,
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

export const VISITOR_STATES: ReadonlyArray<VisitorState> = [
  {
    name: 'a signed-out visitor',
    isLoggedIn: false,
    userLocals: { features: {} },
    cardUsage: null,
  },
  signedIn(
    'a signed-in free visitor',
    { subscriber: false, patreon: false },
    FREE_USAGE
  ),
  signedIn(
    'a free visitor over the monthly limit',
    { subscriber: false, patreon: false },
    OVER_LIMIT_USAGE
  ),
  signedIn(
    'a Pro subscriber',
    { subscriber: true, patreon: false, planSource: 'stripe' },
    UNLIMITED_USAGE
  ),
  signedIn(
    'a pass holder',
    {
      subscriber: true,
      patreon: false,
      passKind: '120d',
      passExpiresAt: FAR_FUTURE,
    },
    UNLIMITED_USAGE
  ),
  signedIn(
    'an Auto Sync subscriber',
    { subscriber: true, patreon: false, planSource: 'stripe' },
    UNLIMITED_USAGE,
    { autoSyncActive: true }
  ),
  signedIn(
    'an iOS app subscriber',
    { subscriber: true, patreon: false, planSource: 'apple' },
    UNLIMITED_USAGE
  ),
  signedIn(
    'an ops user',
    { subscriber: false, patreon: true, planSource: 'lifetime' },
    UNLIMITED_USAGE,
    { features: { ops: true } }
  ),
];

export const ARRIVALS = [
  ['a direct visit', ''],
  ['an MCP referral', '?ref=mcp'],
] as const;

export const VISITOR_CASES = ARRIVALS.flatMap(([arrival, query]) =>
  VISITOR_STATES.map((state) => [state.name, arrival, query, state] as const)
);
