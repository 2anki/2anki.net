import { expect, it } from 'vitest';

import type { PassKind } from '../data_layer/UserPassRepository';
import type { PlanSource } from '../routes/middleware/configureUserLocal';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  coveredPopulations,
  type PopulationSkips,
  type VisitorPopulation,
} from './visitorPopulations';

export const VISITOR_OWNER = 7;
export const VISITOR_AUTO_SYNC_PRODUCT_ID = 'prod_visitor_matrix_auto_sync';
const FAR_FUTURE = new Date('2999-01-01T00:00:00.000Z');

export interface VisitorUserRow {
  id: number;
  owner: number;
  email: string;
  email_verified: boolean;
  patreon: boolean;
  ankify_access: boolean;
  disposable_email: boolean;
}

export interface VisitorPass {
  kind: PassKind;
  expires_at: Date;
  stripe_payment_intent_id: string;
}

export interface VisitorSubscription {
  active: boolean;
  stripe_product_id: string;
}

export interface ServerVisitorState {
  population: VisitorPopulation;
  name: string;
  user: VisitorUserRow | null;
  stripeSubscriber: boolean;
  activePass: VisitorPass | null;
  subscriptions: VisitorSubscription[];
  cardsUsedThisMonth: number;
  locals: Record<string, unknown>;
}

interface AccountInputs {
  email?: string;
  emailVerified?: boolean;
  patreon?: boolean;
  ankifyAccess?: boolean;
  disposableEmail?: boolean;
  stripeSubscriber?: boolean;
  activePass?: VisitorPass | null;
  subscriptions?: VisitorSubscription[];
  cardsUsedThisMonth?: number;
}

function planSourceOf(inputs: AccountInputs): PlanSource {
  if (inputs.stripeSubscriber === true) return 'stripe';
  if (inputs.activePass?.stripe_payment_intent_id.startsWith('apple:')) {
    return 'apple';
  }
  if (inputs.patreon === true) return 'lifetime';
  return null;
}

function passLocals(pass: VisitorPass | null) {
  return {
    subscriber: pass != null,
    passExpiresAt: pass?.expires_at.toISOString() ?? null,
    passKind: pass?.kind ?? null,
  };
}

function account(
  population: VisitorPopulation,
  name: string,
  inputs: AccountInputs = {}
): ServerVisitorState {
  const email = inputs.email ?? `${population}@example.com`;
  const patreon = inputs.patreon === true;
  const stripeSubscriber = inputs.stripeSubscriber === true;
  const activePass = stripeSubscriber ? null : (inputs.activePass ?? null);
  return {
    population,
    name,
    user: {
      id: VISITOR_OWNER,
      owner: VISITOR_OWNER,
      email,
      email_verified: inputs.emailVerified === true,
      patreon,
      ankify_access: inputs.ankifyAccess === true,
      disposable_email: inputs.disposableEmail === true,
    },
    stripeSubscriber,
    activePass,
    subscriptions: inputs.subscriptions ?? [],
    cardsUsedThisMonth: inputs.cardsUsedThisMonth ?? 10,
    locals: {
      owner: VISITOR_OWNER,
      email,
      patreon,
      ankify_access: inputs.ankifyAccess === true,
      ...(stripeSubscriber ? { subscriber: true } : passLocals(activePass)),
      planSource: planSourceOf({ ...inputs, activePass }),
    },
  };
}

export const SERVER_VISITOR_STATES: Readonly<
  Record<VisitorPopulation, ServerVisitorState>
> = {
  'signed-out': {
    population: 'signed-out',
    name: 'a signed-out visitor',
    user: null,
    stripeSubscriber: false,
    activePass: null,
    subscriptions: [],
    cardsUsedThisMonth: 0,
    locals: {},
  },
  free: account('free', 'a signed-in free visitor'),
  'free-over-limit': account(
    'free-over-limit',
    'a free visitor over the monthly limit',
    { cardsUsedThisMonth: MONTHLY_CARD_LIMIT }
  ),
  'throwaway-email': account(
    'throwaway-email',
    'a free visitor on a throwaway email',
    { email: 'visitor@yopmail.com', disposableEmail: true }
  ),
  comp: account('comp', 'a comped Ankify visitor', { ankifyAccess: true }),
  pro: account('pro', 'a Pro subscriber', { stripeSubscriber: true }),
  pass: account('pass', 'a pass holder', {
    activePass: {
      kind: '120d',
      expires_at: FAR_FUTURE,
      stripe_payment_intent_id: 'pi_visitor_matrix_pass',
    },
  }),
  'ios-subscriber': account('ios-subscriber', 'an iOS app subscriber', {
    activePass: {
      kind: 'unlimited',
      expires_at: FAR_FUTURE,
      stripe_payment_intent_id: 'apple:visitor-matrix',
    },
  }),
  'auto-sync': account('auto-sync', 'an Auto Sync subscriber', {
    stripeSubscriber: true,
    subscriptions: [
      { active: true, stripe_product_id: VISITOR_AUTO_SYNC_PRODUCT_ID },
    ],
  }),
  lifetime: account('lifetime', 'a lifetime member', { patreon: true }),
  ops: account('ops', 'an ops user on a free account', {
    email: OPS_OWNER_EMAIL,
    emailVerified: true,
  }),
};

export type VisitorCaseBody = (
  name: string,
  state: ServerVisitorState
) => unknown;

export function eachVisitor(skip: PopulationSkips = {}) {
  const cases = coveredPopulations(skip).map((population) => {
    const state = SERVER_VISITOR_STATES[population];
    return [state.name, state] as const;
  });
  return (title: string, body: VisitorCaseBody) => {
    it.each(cases)(title, async (name, state) => {
      expect.hasAssertions();
      await body(name, state);
    });
  };
}
