import { Request, Response } from 'express';
import AuthenticationService, {
  UserWithOwner,
} from '../../services/AuthenticationService';
import type { Knex } from 'knex';
import UserPassRepository, {
  IUserPassRepository,
  UserPass,
} from '../../data_layer/UserPassRepository';
import {
  IAnonymousPassRepository,
  AnonymousPassRepository,
} from '../../data_layer/AnonymousPassRepository';
import { ValidateAnonymousPassUseCase } from '../../usecases/checkout/ValidateAnonymousPassUseCase';
import { ClaimPassFromTokenUseCase } from '../../usecases/passes/ClaimPassFromTokenUseCase';
import { isAppleSubscriptionPass } from '../../usecases/passes/isAppleSubscriptionPass';
import { getStripe } from '../../lib/integrations/stripe';
import { chatConsentForChosenProvider } from '../../lib/claude/providers/chatConsent';
import {
  holdsOnlySemesterPasses,
  isInSemesterRenewalWindow,
} from '../../lib/passes/semesterRenewal';
import { getEventsSink } from '../../services/events/eventsSinkInstance';

export type PlanSource = 'stripe' | 'apple' | 'lifetime' | null;

function resolvePlanSource(
  isSubscriber: boolean,
  activePass: UserPass | null,
  patreon: boolean
): PlanSource {
  if (isSubscriber) {
    return 'stripe';
  }
  if (activePass != null && isAppleSubscriptionPass(activePass)) {
    return 'apple';
  }
  if (patreon === true) {
    return 'lifetime';
  }
  return null;
}

function resolveStripe() {
  const key = process.env.STRIPE_KEY;
  if (key == null || key === '') {
    return undefined;
  }
  return getStripe();
}

/**
 * Populate `res.locals` from a resolved user for the session-cookie path, so
 * every downstream quota/paying check reads a single trusted locals shape.
 */
export async function applyUserLocals(
  res: Response,
  user: UserWithOwner,
  authService: AuthenticationService,
  database: Knex,
  now?: Date,
  userPassRepo?: IUserPassRepository
) {
  res.locals.owner = user.owner;
  res.locals.email = user.email;
  res.locals.patreon = user.patreon;
  res.locals.ankify_access = user.ankify_access === true;
  res.locals.chat_consent_at = chatConsentForChosenProvider(user);
  res.locals.ai_provider = user.ai_provider ?? null;
  const { isSubscriber, subscriptionInfo } =
    await authService.getSubscriptionState(database, user.email);
  let activePass: UserPass | null = null;
  if (isSubscriber) {
    res.locals.subscriber = true;
  } else {
    const passRepo = userPassRepo ?? new UserPassRepository(database);
    const passClock = now ?? new Date();
    activePass = await passRepo.findActive(user.owner, passClock);
    res.locals.subscriber = activePass != null;
    res.locals.passExpiresAt = activePass?.expires_at.toISOString() ?? null;
    res.locals.passKind = activePass?.kind ?? null;
    res.locals.semesterRenewalOpen =
      isInSemesterRenewalWindow(
        activePass?.kind ?? null,
        activePass?.expires_at ?? null,
        passClock
      ) &&
      holdsOnlySemesterPasses(
        await passRepo.findActivePasses(user.owner, passClock)
      );
    res.locals.semesterRenewalNeedsConfirmedEmail =
      res.locals.semesterRenewalOpen === true &&
      (await authService.holdsUnprovenPlan(database, user.email));
  }
  res.locals.planSource = resolvePlanSource(
    isSubscriber,
    activePass,
    user.patreon === true
  );
  res.locals.subscriptionInfo = subscriptionInfo;
}

// The locals read sends the token as X-Pass-Claim, which only a signed-in
// request acts on, so loading a page without an account never starts the pass
// clock. Uploads send X-Pass-Token, which counts here too.
function resolveClaimToken(req: Request): string | null {
  for (const header of ['x-pass-claim', 'x-pass-token']) {
    const value = req.headers[header];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return null;
}

// A buyer who paid without an account and then signs up in the same browser
// still holds the pass token. Claiming it here is what keeps the pass working
// on the first signed-in request. A failed claim must not fail the request:
// the emailed claim link and the ops grant still reach the same pass.
async function claimPassForUser(
  buildClaimPass: () => ClaimPassFromTokenUseCase,
  owner: number,
  email: string,
  passToken: string,
  now?: Date
) {
  try {
    await buildClaimPass().execute(owner, email, passToken, now ?? new Date());
  } catch (error) {
    console.error('[pass] session claim failed', error);
  }
}

export async function configureUserLocal(
  req: Request,
  res: Response,
  authService: AuthenticationService,
  database: Knex,
  anonPassRepo?: IAnonymousPassRepository,
  now?: Date,
  validateAnonymousPass?: ValidateAnonymousPassUseCase,
  userPassRepo?: IUserPassRepository,
  claimPass?: ClaimPassFromTokenUseCase
) {
  const passToken = req.headers['x-pass-token'];
  const hasPassToken = typeof passToken === 'string' && passToken.length > 0;
  const repo = () => anonPassRepo ?? new AnonymousPassRepository(database);
  const validator = () =>
    validateAnonymousPass ??
    new ValidateAnonymousPassUseCase(repo(), resolveStripe());

  const user = await authService.getUserFrom(req.cookies.token);
  if (user) {
    const claimToken = resolveClaimToken(req);
    if (claimToken != null && user.email != null) {
      await claimPassForUser(
        () =>
          claimPass ??
          new ClaimPassFromTokenUseCase(
            validator(),
            repo(),
            userPassRepo ?? new UserPassRepository(database),
            getEventsSink()
          ),
        user.owner,
        user.email,
        claimToken,
        now
      );
    }
    await applyUserLocals(res, user, authService, database, now, userPassRepo);
    return;
  }

  if (hasPassToken) {
    const result = await validator().execute(passToken, now ?? new Date());
    if (result.valid && result.pass != null) {
      res.locals.subscriber = true;
      res.locals.passKind = result.pass.kind;
      res.locals.passExpiresAt = result.pass.expires_at.toISOString();
      res.locals.anonymousPassId = result.pass.id;
    }
  }
}
