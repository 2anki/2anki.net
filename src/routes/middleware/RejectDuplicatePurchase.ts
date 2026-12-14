import { NextFunction, Request, Response } from 'express';
import type { Knex } from 'knex';

import AuthenticationService from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import UserPassRepository, {
  IUserPassRepository,
} from '../../data_layer/UserPassRepository';
import { getDatabase } from '../../data_layer';
import {
  holdsOnlySemesterPasses,
  isInSemesterRenewalWindow,
} from '../../lib/passes/semesterRenewal';
import {
  HeldEntitlements,
  PurchaseKind,
  resolvePurchaseBlock,
} from '../../usecases/checkout/resolvePurchaseBlock';

export interface PurchaseGuardDeps {
  database: Knex;
  authService: Pick<
    AuthenticationService,
    'getIsSubscriber' | 'holdsUnprovenPlan'
  >;
  usersRepository: Pick<UsersRepository, 'getById'>;
  userPassRepository: IUserPassRepository;
  now: () => Date;
}

// Mirrors resolvePlanSource in configureUserLocal: an Apple-billed plan is an
// unlimited pass whose payment intent carries the apple: prefix. We cannot
// cancel or refund it, so it must never be bought over.
const isAppleBilled = (
  kind: string | null,
  paymentIntentId: string | undefined
): boolean =>
  kind === 'unlimited' && (paymentIntentId ?? '').startsWith('apple:');

export const readHeldEntitlements = async (
  owner: number,
  deps: PurchaseGuardDeps
): Promise<HeldEntitlements> => {
  const user = await deps.usersRepository.getById(String(owner));
  const email = user?.email ?? '';
  const activeSubscription =
    email === ''
      ? false
      : await deps.authService.getIsSubscriber(deps.database, email);
  const unprovenSubscription =
    email === ''
      ? false
      : await deps.authService.holdsUnprovenPlan(deps.database, email);
  const now = deps.now();
  const activePass = await deps.userPassRepository.findActive(owner, now);
  const activePassKind = activePass?.kind ?? null;
  const activePassExpiresAt = activePass?.expires_at ?? null;

  return {
    lifetime: user?.patreon === true,
    activeSubscription,
    unprovenSubscription,
    billedThroughApple: isAppleBilled(
      activePass?.kind ?? null,
      activePass?.stripe_payment_intent_id
    ),
    activePassKind,
    activePassExpiresAt,
    semesterRenewalOpen:
      isInSemesterRenewalWindow(activePassKind, activePassExpiresAt, now) &&
      holdsOnlySemesterPasses(
        await deps.userPassRepository.findActivePasses(owner, now)
      ),
  };
};

// The checkout routes took nothing but an auth check, so anyone holding a plan
// could POST them and pay for a second one; only the UI stood in the way, and
// the UI has been wrong before (#4620). Anonymous callers pass through — there
// is no account to read an entitlement from.
export const CLAIMED_ACCOUNT_BLOCK = {
  code: 'claimed_account_covered',
  message:
    'The account connected to your chat cannot take another pass right now. Sign in to see why.',
};

export const makeRejectDuplicatePurchase = (
  kind: PurchaseKind,
  deps: PurchaseGuardDeps
) => {
  return async (_req: Request, res: Response, next: NextFunction) => {
    const owner = res.locals.owner ?? res.locals.claimedOwner;
    if (owner == null) {
      return next();
    }

    const held = await readHeldEntitlements(Number(owner), deps);
    const blocked = resolvePurchaseBlock(kind, held);
    if (blocked == null) {
      return next();
    }
    // A link holder is not signed in, so the answer says nothing about which
    // plan the account holds or when it ends.
    return res
      .status(409)
      .json(res.locals.owner == null ? CLAIMED_ACCOUNT_BLOCK : blocked);
  };
};

export const RejectDuplicatePurchase = (kind: PurchaseKind) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    const database = getDatabase();
    const guard = makeRejectDuplicatePurchase(kind, {
      database,
      authService: new AuthenticationService(
        new TokenRepository(database),
        new UsersRepository(database)
      ),
      usersRepository: new UsersRepository(database),
      userPassRepository: new UserPassRepository(database),
      now: () => new Date(),
    });
    return guard(req, res, next);
  };
};
