import crypto from 'node:crypto';
import express from 'express';
import { InMemoryRateLimiter } from '../lib/rateLimit/InMemoryRateLimiter';
import {
  hashIp,
  ipRateLimitBucket,
  resolveClientIp,
} from '../lib/rateLimit/ipHelpers';

// The reset-redemption endpoint is unauthenticated by nature, so throttle
// per-IP attempts to keep it from being usable for token guessing.
const newPasswordRateLimiter = new InMemoryRateLimiter({
  windowMs: 15 * 60 * 1000,
  perKeyMax: 10,
  globalMax: 500,
});

import AuthenticationService, {
  UserWithOwner,
} from '../services/AuthenticationService';
import UsersService, {
  type MagicTokenClaim,
  type StartedMagicLink,
} from '../services/UsersService';
import { getRedirect, markConnectorReturn } from './helpers/getRedirect';
import { recordUnverifiedSignin } from './helpers/recordUnverifiedSignin';
import { sanitizeRelativeRedirect } from './helpers/sanitizeRelativeRedirect';
import { takeMcpLoginReturn } from '../lib/mcp/loginReturn';
import {
  type LoginReturnMethod,
  logLoginReturnUsed,
  rememberLoginReturn,
  takeLoginReturn,
} from '../lib/auth/loginReturn';
import {
  GOOGLE_STATE_COOKIE,
  MICROSOFT_STATE_COOKIE,
  NOTION_STATE_COOKIE,
  notionLoginNonce,
  startOAuthSignIn,
  takeOAuthState,
} from '../lib/auth/oauthState';
import {
  googleSignInUrl,
  microsoftSignInUrl,
} from '../lib/auth/providerSignInUrl';
import { parseSignupOrigin } from './helpers/parseSignupOrigin';
import { normalizeEmail } from '../lib/email/isValidEmailShape';
import {
  parseFirstTouch,
  FirstTouchAttribution,
} from './helpers/parseFirstTouch';
import { readAdClickCookie } from '../lib/attribution/adClick';
import { readGaMeasurement } from '../usecases/checkout/gaClientId';
import {
  clearSessionCookieOptions,
  sessionCookieOptions,
} from '../shared/session';
import {
  DUMMY_PASSWORD_HASH,
  failedSignInComparesAStoredHash,
} from '../lib/auth/evenSignInCost';
import {
  PasswordLoginThrottle,
  knownAccountLoginAttempt,
  unknownAccountLoginAttempt,
} from '../lib/auth/passwordLoginThrottle';
import { errorName } from '../lib/log/errorName';
import {
  loginAttemptSubject,
  type PasswordAttemptCap,
} from '../services/PasswordAttemptCap';

import { sendIndex } from './IndexController/sendIndex';
import { consentRegionForRequest } from '../lib/http/consentRegion';
import { hasSessionCookie } from '../lib/http/sessionHint';
import { getRandomUUID } from '../shared/helpers/getRandomUUID';
import SubscriptionService from '../services/SubscriptionService';
import { isOpsOwnerEmail } from '../lib/ops/opsOwner';
import { cardAllowanceFor, MONTHLY_CARD_LIMIT } from '../lib/limits';
import {
  GetAiCreditsUseCase,
  createAiCreditReaders,
} from '../usecases/ai/GetAiCreditsUseCase';
import UsersRepository from '../data_layer/UsersRepository';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import { AppleTokenRevocationService } from '../services/AppleTokenRevocationService';
import { UsersId } from '../data_layer/public/Users';
import { isPaying } from '../lib/isPaying';
import NotionRepository from '../data_layer/NotionRespository';
import hashToken from '../lib/misc/hashToken';
import {
  clearMagicLinkBinding,
  isBoundToThisBrowser,
  isPrefetchRequest,
  isSameOriginJsonRequest,
  rememberMagicLinkBinding,
  requireMagicLinkSecret,
} from '../lib/auth/magicLinkBinding';
import { maskEmail } from '../lib/auth/maskEmail';
import { extractCountryFromRequest } from '../lib/http/extractCountryFromRequest';
import { isBotUserAgent } from '../lib/http/isBotUserAgent';
import { analyticsAnonId } from '../lib/http/consentRegion';
import { RecordUserVisibleErrorUseCase } from '../usecases/observability/RecordUserVisibleErrorUseCase';
import { summarizeOutboundError } from '../services/observability/summarizeOutboundError';
import { mapEntitlement } from './helpers/mapEntitlement';
import { hasAnkifyAccess } from '../lib/ankify/access';
import { getOwnerId } from '../lib/User/getOwner';
import EmailChangeTokenRepository from '../data_layer/EmailChangeTokenRepository';
import { RequestEmailChangeUseCase } from '../usecases/users/RequestEmailChangeUseCase';
import { ConfirmEmailChangeUseCase } from '../usecases/users/ConfirmEmailChangeUseCase';
import {
  createAiProviderUseCases,
  type AiProviderChoice,
} from '../usecases/aiProvider/AiProviderUseCases';
import type { IEmailService } from '../services/EmailService/EmailService';
import { chatConsentProvider } from '../lib/claude/providers/chatConsent';
import {
  sessionClientOfSignIn,
  type SessionClient,
} from '../lib/auth/sessionClient';

function readFirstTouchCookie(req: express.Request): FirstTouchAttribution {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  return parseFirstTouch(cookies?.first_touch);
}

function readAnalyticsAnonId(req: express.Request): string | null {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const anonId = cookies?.anon_id;
  return analyticsAnonId(req, typeof anonId === 'string' ? anonId : null);
}

// Neither answer is a 2xx, so a page loaded before this release falls into its
// error branch and shows the message instead of treating it as a sign-in.
const MAGIC_LINK_CONFIRM_NEEDED = 428;
const MAGIC_LINK_ALREADY_SIGNED_IN = 409;

const MAGIC_LINK_EXPIRED = {
  message: 'This link is invalid or has expired.',
  code: 'expired',
} as const;

const PASSWORD_LOGIN_THROTTLED = {
  message:
    'Too many sign-in attempts. Try again in 15 minutes, or sign in with an email link.',
  code: 'rate_limited',
} as const;

const MAGIC_LINK_NETWORK_LIMITED = {
  message:
    'Too many sign-in links were asked for from this network. Try again in a few minutes.',
  code: 'rate_limited',
} as const;

type MagicLinkOutcome =
  | 'signed_in_direct'
  | 'confirmed'
  | 'confirm_shown'
  | 'prefetch_ignored'
  | 'already_signed_in'
  | 'spent'
  | 'invalid';

// Measurement only: a sign-in that already spent its token must not fail
// because the log line could not be written.
function logMagicLink(
  outcome: MagicLinkOutcome,
  claim: { userId: number | null; purpose?: string }
): void {
  try {
    console.info('password_reset.magic_link', {
      outcome,
      purpose: claim.purpose ?? null,
      user_id_hash:
        claim.userId == null ? null : hashToken(String(claim.userId)),
    });
  } catch (error) {
    console.error('Magic link log line failed:', error);
  }
}

interface UnboundCallbackRefusal {
  surface: 'oauth_google' | 'oauth_microsoft' | 'oauth_notion';
  stateCookie: string;
  signInAgain: string;
}

type NonEmailSignupSurface =
  | 'oauth_google'
  | 'oauth_microsoft'
  | 'oauth_apple'
  | 'oauth_notion';

const NON_EMAIL_SIGNUP_NOTICE: Record<NonEmailSignupSurface, string> = {
  oauth_google: '/login?error=google_email_invalid',
  oauth_microsoft: '/login?error=microsoft_email_invalid',
  oauth_apple: '/login?error=apple_email_invalid',
  oauth_notion: '/login?error=notion_email_invalid',
};

class UsersController {
  constructor(
    private readonly userService: UsersService,
    private readonly authService: AuthenticationService,
    private readonly db: ReturnType<typeof import('../data_layer').getDatabase>,
    private readonly recordError: RecordUserVisibleErrorUseCase | null = null,
    private readonly emailService: IEmailService | null = null,
    private readonly passwordAttemptCap: PasswordAttemptCap | null = null
  ) {}

  async newPassword(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const resetToken = req.body.reset_token;
    const { password } = req.body;

    if (this.authService.isNewPasswordValid(resetToken, password)) {
      return res.status(400).send({ message: 'invalid' });
    }

    if (!newPasswordRateLimiter.check(hashIp(resolveClientIp(req)))) {
      return res.status(429).send({ message: 'invalid' });
    }

    try {
      // Resolve the owner before redeeming, because redeeming clears the
      // token.
      const owner = await this.userService.getUserByLiveResetToken(resetToken);
      const updated = await this.userService.resetPasswordEndingAccess(
        await this.authService.getHashPassword(password),
        resetToken
      );
      // No row matched: the token is unknown, already used, or past its
      // window. Same response either way so the endpoint cannot be used to
      // probe which tokens exist.
      if (updated === 0 || owner?.id == null) {
        return res.status(400).send({ message: 'invalid' });
      }
      try {
        await this.userService.markEmailVerified(
          owner.id.toString(),
          'password_reset'
        );
      } catch (error) {
        // The password already changed; a missed verification mark must not
        // report the reset as failed.
        console.error('[newPassword] could not mark email verified', error);
      }
      res.status(200).send({ message: 'ok' });
    } catch (error) {
      console.info('Update password failed');
      console.error(error);
      next(new Error('Failed to create new password.'));
    }
  }

  async logOut(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const { token } = req.cookies;

    if (!token) {
      res.status(400).json({ error: 'Token cookie missing' });
      return;
    }

    // Cleared before the delete on purpose: the browser ends signed out even if the delete fails.
    res.clearCookie('token', clearSessionCookieOptions());
    try {
      await this.authService.logOut(token);
      res.status(200).json({ message: 'ok' });
    } catch (error) {
      next(error);
    }
  }

  async logOutEverywhere(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const { owner } = res.locals;

    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    try {
      await this.authService.logOutEverywhere(owner);
      res.clearCookie('token', clearSessionCookieOptions());
      return res.status(200).json({ message: 'ok' });
    } catch (error) {
      return next(error);
    }
  }

  // One answer for every refused password, so it never says whether the address
  // has an account. What an owner needs to know is in the sign-in link email.
  private refuseLogin(res: express.Response) {
    return res.status(401).json({ message: 'Wrong email or password.' });
  }

  async login(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    console.debug('Login attempt');
    const { email, password } = req.body;
    if (!this.authService.isValidLogin(email, password)) {
      return res.status(400).json({
        message: 'Invalid user data. Required  email and password!',
      });
    }

    const clientIp = resolveClientIp(req);
    try {
      const user = await this.userService.getUserFrom(email);
      const attempt = user
        ? knownAccountLoginAttempt(user.id, clientIp)
        : unknownAccountLoginAttempt(
            await this.userService.foldedLoginIdentifier(email),
            clientIp
          );
      const verdict = this.#passwordLoginThrottle.verdict(attempt);
      if (!verdict.allowed) {
        console.info('auth.password_login', { outcome: verdict.reason });
        res.set('Retry-After', String(verdict.retryAfterSeconds));
        return res.status(429).json(PASSWORD_LOGIN_THROTTLED);
      }
      this.#passwordLoginThrottle.recordFailure(attempt);
      const accountWide = await this.claimAccountWideLoginAttempt(email);
      if (accountWide?.claim.allowed === false) {
        console.info('auth.password_login', {
          outcome: 'throttled_account_wide',
        });
        res.set('Retry-After', String(accountWide.claim.retryAfterSeconds));
        return res.status(429).json(PASSWORD_LOGIN_THROTTLED);
      }

      if (!user) {
        await this.authService.comparePasswordYielding(
          password,
          DUMMY_PASSWORD_HASH
        );
        return this.refuseLogin(res);
      }

      const isMatch = await this.authService.comparePasswordYielding(
        password,
        user.password
      );
      if (!isMatch) {
        if (!failedSignInComparesAStoredHash(user.password)) {
          await this.authService.comparePasswordYielding(
            password,
            DUMMY_PASSWORD_HASH
          );
        }
        return this.refuseLogin(res);
      }

      const token = await this.authService.newJWTToken(
        user.id,
        sessionClientOfSignIn(req.headers)
      );
      if (token) {
        await this.authService.persistToken(token, user.id.toString());
        const session = await this.authService.confirmSessionPassword(
          token,
          user.id.toString(),
          user.password
        );
        if (!session.kept) {
          return this.refuseLogin(res);
        }
        this.#passwordLoginThrottle.recordSuccess(attempt);
        this.clearAccountWideLoginAttempts(accountWide?.subject);
        await this.userService.updateLastLoginAt(user.id.toString());
        res.cookie('token', token, sessionCookieOptions());
        const redirect = await this.landingForUser(
          req,
          res,
          user.id,
          'password'
        );
        res.status(200).json({ token, redirect });
      }
    } catch (error) {
      console.info('Login failed');
      console.error(error);
      next(
        new Error('Failed to login, please try again or register your account.')
      );
    }
  }

  private async claimAccountWideLoginAttempt(email: string) {
    if (this.passwordAttemptCap == null) {
      return null;
    }
    const subject = loginAttemptSubject(
      await this.userService.foldedLoginIdentifier(email)
    );
    return { subject, claim: await this.passwordAttemptCap.claim(subject) };
  }

  private clearAccountWideLoginAttempts(subject: string | undefined) {
    if (subject == null) {
      return;
    }
    this.passwordAttemptCap?.clear(subject).catch((error: unknown) => {
      console.error('auth.password_login', {
        outcome: 'account_wide_clear_failed',
        error: errorName(error),
      });
    });
  }

  async register(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    if (!req.body || !this.isValidUser(req.body.password, req.body.email)) {
      res.status(400).json({
        message: 'Invalid user data. Required email and password!',
      });
      return;
    }

    const email = normalizeEmail(req.body.email);
    if (email == null) {
      return res.status(400).json({
        message: 'Enter a full email address, like name@example.com.',
        code: 'invalid_email',
      });
    }

    const doesUserExist = await this.userService.getUserFrom(email);
    if (doesUserExist) {
      console.debug('User already exists');
      return res.status(400).json({
        message:
          'An account with this email already exists. Try logging in instead.',
      });
    }

    const password = await this.authService.getHashPassword(req.body.password);
    const { name } = req.body;
    const firstTouch = readFirstTouchCookie(req);
    const signupOrigin =
      firstTouch.signupOrigin ?? parseSignupOrigin(req.body.source);
    try {
      await this.userService.register(
        name ?? '',
        password,
        email,
        signupOrigin,
        {
          method: 'password',
          anonymousId: readAnalyticsAnonId(req),
          referrer: firstTouch.signupReferrer,
          attribution: readAdClickCookie(req),
          ...readGaMeasurement(req),
        }
      );
      const newUser = await this.userService.getUserFrom(email);
      if (newUser) {
        try {
          const country = extractCountryFromRequest(req);
          if (country != null) {
            await new UsersRepository(this.db).setSignupCountryIfMissing(
              newUser.id,
              country
            );
          }
        } catch {
          // country capture is best-effort
        }
        const token = await this.authService.newJWTToken(
          newUser.id,
          sessionClientOfSignIn(req.headers)
        );
        if (token) {
          await this.authService.persistToken(token, newUser.id.toString());
          await this.userService.updateLastLoginAt(newUser.id.toString());
          res.cookie('token', token, sessionCookieOptions());
          return res.status(200).json({ message: 'ok' });
        }
      }
      res.status(200).json({ message: 'ok' });
    } catch (error) {
      console.info('Register failed');
      console.error(error);
      return next(error);
    }
  }

  async resetPassword(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    try {
      const token = req.params.id;
      const isValid = await this.authService.isValidToken(token);
      if (isValid) {
        return sendIndex(res, '', consentRegionForRequest(req));
      }
      return res.redirect('/login');
    } catch (error) {
      console.info('Reset password failed');
      console.error(error);
      next(error);
    }
  }

  private async resolveSignupCountry(
    user: UserWithOwner | null,
    req: express.Request
  ): Promise<string | null> {
    if (user?.id == null) return null;
    const repo = new UsersRepository(this.db);
    try {
      const existing = await repo.getSignupCountry(user.id);
      if (existing != null) return existing;
    } catch {
      return null;
    }
    const fromHeader = extractCountryFromRequest(req);
    if (fromHeader == null) return null;
    try {
      await repo.setSignupCountryIfMissing(user.id, fromHeader);
    } catch {
      // best-effort write; ignore so getLocals stays robust in tests
    }
    return fromHeader;
  }

  async getLocals(req: express.Request, res: express.Response) {
    const { locals } = res;
    const user: UserWithOwner | null = await this.authService.getUserFrom(
      req.cookies.token
    );
    const linkedEmail = user?.owner
      ? await this.userService.getSubscriptionLinkedEmail(user.owner.toString())
      : null;
    const signupCountry = await this.resolveSignupCountry(user, req);

    const featureFlags = {
      kiUI: false,
      ops: isOpsOwnerEmail(user?.email),
    };

    // featureFlags.kiUI = user?.patreon || res.locals.subscriber;

    const autoSyncProductId = process.env.AUTO_SYNC_PRODUCT_ID ?? '';

    const userSubs = user?.email
      ? await SubscriptionService.getUserActiveSubscriptions(user.email)
      : [];
    const autoSyncActive = hasAnkifyAccess(user, userSubs, autoSyncProductId);

    let freePrintAvailable: boolean | null = null;
    if (user?.owner != null) {
      const { prints_used } = await new UsersRepository(this.db).getPrintUsage(
        user.owner
      );
      freePrintAvailable = prints_used < 1;
    }

    const pendingEmailChange = await this.resolvePendingEmailChange(
      user?.owner
    );
    const claudeCardsByDefault = await this.resolveClaudeCardsByDefault(
      user?.owner,
      isPaying(locals)
    );
    const aiProviders = await this.resolveAiProviders(user?.owner);

    const response = {
      user: {
        id: user?.id,
        name: user?.name,
        patreon: user?.patreon,
        email: user?.email,
        email_verified: user?.email_verified ?? false,
        ankify_welcome_seen: user?.ankify_welcome_seen ?? false,
        signup_country: signupCountry,
        chat_consent_at: user?.chat_consent_at ?? null,
        chat_consent_provider: user == null ? null : chatConsentProvider(user),
        created_at: user?.created_at ?? null,
        onboarded_at: user?.onboarded_at ?? null,
        disposable_email: user?.disposable_email === true && !isPaying(locals),
      },
      locals,
      entitlement: mapEntitlement(locals),
      linked_email: linkedEmail,
      features: featureFlags,
      autoSyncActive,
      freePrintAvailable,
      pending_email_change: pendingEmailChange,
      claudeCardsByDefault,
      aiProviders,
    };

    return res.json(response);
  }

  private async resolveAiProviders(
    owner: UsersId | number | undefined
  ): Promise<AiProviderChoice | null> {
    if (owner == null) {
      return null;
    }
    try {
      const choice = await createAiProviderUseCases(this.db).getChoice.execute(
        Number(owner)
      );
      return { offered: [...choice.offered], chosen: choice.chosen };
    } catch (error) {
      console.error('[locals] AI provider read failed', errorName(error));
      return null;
    }
  }

  private async resolveClaudeCardsByDefault(
    owner: UsersId | number | undefined,
    paying: boolean
  ): Promise<boolean> {
    if (owner == null || !paying) {
      return false;
    }
    try {
      return await this.userService.hasClaudeCardsByDefault(
        Number(owner),
        paying
      );
    } catch (error) {
      console.error('[locals] Claude default read failed', error);
      return false;
    }
  }

  private async resolvePendingEmailChange(
    owner: UsersId | number | undefined
  ): Promise<{ new_email: string; requested_at: string } | null> {
    if (owner == null) {
      return null;
    }
    try {
      const pending = await new EmailChangeTokenRepository(
        this.db
      ).findLivePendingByUser(Number(owner), new Date());
      if (pending == null) {
        return null;
      }
      return {
        new_email: pending.new_email,
        requested_at: new Date(pending.created_at).toISOString(),
      };
    } catch {
      return null;
    }
  }

  async markAnkifyWelcomeSeen(_req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    await this.userService.markAnkifyWelcomeSeen(owner);
    return res.json({ ok: true });
  }

  async requestEmailChange(req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    if (this.emailService == null) {
      return res.status(500).json({ message: 'Email change is unavailable.' });
    }

    const newEmail =
      typeof req.body?.new_email === 'string' ? req.body.new_email : '';
    const password =
      typeof req.body?.password === 'string' ? req.body.password : '';

    const useCase = new RequestEmailChangeUseCase(
      new EmailChangeTokenRepository(this.db),
      new UsersRepository(this.db),
      new OauthIdentitiesRepository(this.db),
      this.emailService,
      (plain, hash) => this.authService.comparePasswordYielding(plain, hash)
    );

    const outcome = await useCase.execute({
      userId: Number(owner),
      newEmail,
      password,
    });

    if (outcome.ok) {
      return res
        .status(200)
        .json({ message: 'Check your new inbox for a confirmation link.' });
    }

    return this.#respondRequestEmailChangeError(res, outcome.reason);
  }

  #respondRequestEmailChangeError(
    res: express.Response,
    reason:
      | 'invalid_email'
      | 'same_as_current'
      | 'wrong_password'
      | 'set_password_first'
      | 'rate_limited'
  ) {
    switch (reason) {
      case 'invalid_email':
        return res
          .status(400)
          .json({ message: 'Enter a valid email address.' });
      case 'same_as_current':
        return res.status(400).json({ message: 'That is already your email.' });
      case 'wrong_password':
        return res
          .status(401)
          .json({ message: 'That password is not correct.' });
      case 'set_password_first':
        return res.status(403).json({
          reason: 'set_password_first',
          message: 'Set a password first, then change your email from here.',
        });
      case 'rate_limited':
        return res
          .status(429)
          .json({ message: 'Too many attempts. Try again later.' });
    }
  }

  async confirmEmailChange(req: express.Request, res: express.Response) {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token : '';
    if (rawToken.trim().length === 0) {
      return res.status(400).json({ message: 'Token is required.' });
    }

    const useCase = new ConfirmEmailChangeUseCase(
      new EmailChangeTokenRepository(this.db),
      new UsersRepository(this.db),
      (userId) => this.authService.logOutEverywhere(userId)
    );

    const outcome = await useCase.execute(rawToken);

    if (outcome.ok) {
      res.clearCookie('token', clearSessionCookieOptions());
      return res.status(200).json({ message: 'Email updated.' });
    }

    if (outcome.reason === 'email_taken') {
      return res.status(409).json({
        reason: 'email_taken',
        message: 'That email is now in use by another account.',
      });
    }

    return res.status(400).json({
      reason: 'invalid_token',
      message: 'This link is invalid or has expired.',
    });
  }

  async cancelEmailChange(_req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const removed = await new EmailChangeTokenRepository(
      this.db
    ).expireLivePendingByUser(Number(owner), new Date());
    return res.status(200).json({ cancelled: removed > 0 });
  }

  async deleteAccount(req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (!owner) {
      return res.status(400).json({});
    }

    try {
      const user = await this.userService.getUserById(owner);
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }

      // This account may not cancel a plan on an address it has not proven, and
      // deleting past it would leave that plan billing with no account.
      if (await SubscriptionService.hasPlanOutOfReach(user.email)) {
        return res.status(409).json({
          message:
            "We can't cancel a plan billed to this email from here. Confirm your email with a sign-in link and try again, or email support@2anki.net.",
        });
      }

      // A failed Stripe cancel must block the deletion: with the account row
      // gone there is no user left to retry from, the reconcile sweep is off
      // in production, and the subscription would keep billing a ghost.
      try {
        await SubscriptionService.cancelUserSubscriptions(
          user.email,
          'immediate',
          true
        );
      } catch (cancelError) {
        console.error(
          'Subscription cancellation failed during account deletion:',
          summarizeOutboundError(cancelError)
        );
        return res.status(502).json({
          message:
            "We couldn't cancel your subscription, so your account was not deleted. Try again in a minute.",
        });
      }

      await new AppleTokenRevocationService(
        new OauthIdentitiesRepository(this.db),
        this.authService,
        'account_deletion'
      ).revokeForUser(user.id);

      const noticeLanguage = user.language ?? null;
      await this.userService.deleteUser(owner, new NotionRepository(this.db));
      if (res.locals.unprovenDeletion === true) {
        await this.#sendDeletedNotice(user.email, noticeLanguage);
      }
      res.clearCookie('token', clearSessionCookieOptions());
      res.status(200).json({});
    } catch (error) {
      console.info('Delete account failed');
      console.error(error);
      return res.status(500).json({ message: 'Failed to delete account' });
    }
  }

  async #sendDeletedNotice(email: string, language: string | null) {
    if (this.emailService == null) {
      return;
    }
    try {
      await this.emailService.sendAccountDeletedNoticeEmail(email, language);
      console.info('account.delete_notice', { outcome: 'sent' });
    } catch {
      console.error('account.delete_notice', { outcome: 'failed' });
    }
  }

  async getCardUsage(_req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (!owner) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const unlimited = isPaying(res.locals);
    if (unlimited) {
      return res.status(200).json({
        cards_used: 0,
        cards_limit: MONTHLY_CARD_LIMIT,
        unlimited: true,
      });
    }

    try {
      const usersRepository = new UsersRepository(this.db);
      const { used, limit } = cardAllowanceFor(
        await usersRepository.getCardUsage(owner)
      );
      return res.status(200).json({
        cards_used: used,
        cards_limit: limit,
        unlimited: false,
      });
    } catch (error) {
      console.info('Get card usage failed');
      console.error(error);
      return res.status(500).json({ message: 'Failed to load card usage' });
    }
  }

  async getAiCredits(_req: express.Request, res: express.Response) {
    const ownerId = getOwnerId(res);
    if (ownerId == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    try {
      const useCase = new GetAiCreditsUseCase(createAiCreditReaders(this.db));
      const result = await useCase.execute(ownerId, new Date(), {
        paying: isPaying(res.locals),
      });
      return res.status(200).json(result);
    } catch (error) {
      console.info('Get AI credits failed');
      console.error(error);
      return res.status(500).json({ message: 'Failed to load AI credits' });
    }
  }

  async checkUser(req: express.Request, res: express.Response) {
    const user = await this.authService.getUserFrom(req.cookies.token);
    if (user) {
      res.redirect(getRedirect(req));
    } else {
      if (hasSessionCookie(req)) {
        res.clearCookie('token', clearSessionCookieOptions());
      }
      rememberLoginReturn(req, res);
      sendIndex(res, '', consentRegionForRequest(req));
    }
  }

  showRegister(req: express.Request, res: express.Response) {
    rememberLoginReturn(req, res);
    sendIndex(
      res,
      req.path,
      consentRegionForRequest(req),
      hasSessionCookie(req)
    );
  }

  patreon(req: express.Request, res: express.Response) {
    return res.redirect('https://www.patreon.com/alemayhu');
  }

  public isValidUser(password: string, email: string) {
    if (!password || !email) {
      return false;
    }
    return true;
  }

  startGoogleSignIn(req: express.Request, res: express.Response) {
    rememberLoginReturn(req, res);
    const url = startOAuthSignIn(res, GOOGLE_STATE_COOKIE, googleSignInUrl);
    return res.redirect(url ?? '/login?error=google_signin_failed');
  }

  startMicrosoftSignIn(req: express.Request, res: express.Response) {
    rememberLoginReturn(req, res);
    const url = startOAuthSignIn(
      res,
      MICROSOFT_STATE_COOKIE,
      microsoftSignInUrl
    );
    return res.redirect(url ?? '/login?error=microsoft_signin_failed');
  }

  async #sessionUser(token: unknown): Promise<UserWithOwner | null> {
    if (typeof token !== 'string' || token === '') {
      return null;
    }
    return this.authService.getUserFrom(token);
  }

  async #refuseUnboundCallback(
    req: express.Request,
    res: express.Response,
    refusal: UnboundCallbackRefusal
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const hadStateCookie = cookies?.[refusal.stateCookie] != null;
    const userAgent = req.headers?.['user-agent'] ?? null;
    const signedIn = await this.#sessionUser(cookies?.token);
    const context = {
      alreadySignedIn: signedIn != null,
      hadStateCookie,
      hadStateParam: req.query?.state != null,
      userAgent,
    };
    if (signedIn != null) {
      await this.recordError?.execute({
        userId: signedIn.id,
        surface: refusal.surface,
        code: hadStateCookie ? 'oauth_state_mismatch' : 'oauth_repeat_callback',
        context,
      });
      return res.redirect(await this.#signedInLanding(signedIn.id));
    }
    if (!isBotUserAgent(userAgent)) {
      await this.recordError?.execute({
        userId: null,
        surface: refusal.surface,
        code: 'oauth_state_mismatch',
        context,
      });
    }
    return res.redirect(refusal.signInAgain);
  }

  async #refuseNonEmailSignup(
    res: express.Response,
    surface: NonEmailSignupSurface
  ) {
    await this.recordError?.execute({
      userId: null,
      surface,
      code: 'oauth_email_invalid',
    });
    return res.redirect(NON_EMAIL_SIGNUP_NOTICE[surface]);
  }

  async loginWithGoogle(req: express.Request, res: express.Response) {
    console.debug('Login with google');
    if (!takeOAuthState(req, res, GOOGLE_STATE_COOKIE, req.query.state)) {
      return this.#refuseUnboundCallback(req, res, {
        surface: 'oauth_google',
        stateCookie: GOOGLE_STATE_COOKIE,
        signInAgain: '/login?error=google_signin_expired',
      });
    }
    const { code } = req.query;
    if (!code) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_google',
        code: 'oauth_cancelled',
      });
      return res.redirect('/login?error=google_signin_failed');
    }

    const loginRequest = await this.authService.loginWithGoogle(code as string);

    if (!loginRequest.ok) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_google',
        code:
          loginRequest.reason === 'email_not_verified'
            ? 'oauth_email_not_verified'
            : 'oauth_token_exchange_failed',
        context: {
          reason: loginRequest.reason,
          message: loginRequest.message,
          userAgent: req.headers?.['user-agent'] ?? null,
        },
      });
      return res.redirect('/login?error=google_signin_failed');
    }

    const { email, name } = loginRequest;
    if (email == null) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_google',
        code: 'oauth_token_exchange_failed',
        context: { reason: 'missing_email_claim' },
      });
      return res.redirect('/login?error=google_signin_failed');
    }

    let user = await this.userService.getUserFrom(email);
    const isNewUser = !user;
    if (!user) {
      if (normalizeEmail(email) == null) {
        return this.#refuseNonEmailSignup(res, 'oauth_google');
      }
      const hashedPassword =
        await this.authService.getHashPassword(getRandomUUID());
      await this.userService.registerVerifiedIdentity(
        name ?? email,
        hashedPassword,
        email,
        readFirstTouchCookie(req).signupOrigin ?? 'google',
        {
          method: 'google',
          anonymousId: readAnalyticsAnonId(req),
          referrer: readFirstTouchCookie(req).signupReferrer,
          attribution: readAdClickCookie(req),
          ...readGaMeasurement(req),
        }
      );
      user = await this.userService.getUserFrom(email);
    }
    if (isNewUser && user) {
      try {
        const country = extractCountryFromRequest(req);
        if (country != null) {
          await new UsersRepository(this.db).setSignupCountryIfMissing(
            user.id,
            country
          );
        }
      } catch {
        // country capture is best-effort
      }
    }

    if (!user) {
      console.info('Failed to create user');
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_google',
        code: 'oauth_user_creation_failed',
      });
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }

    if (!isNewUser) recordUnverifiedSignin(user, 'google');
    await this.userService.markEmailVerified(user.id.toString(), 'google');

    const token = await this.authService.newJWTToken(
      user.id,
      sessionClientOfSignIn(req.headers)
    );
    if (!token) {
      console.info('Failed to create token');
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }
    await this.authService.persistToken(token, user.id.toString());
    await this.userService.updateLastLoginAt(user.id.toString());
    res.cookie('token', token, sessionCookieOptions());
    res
      .status(200)
      .redirect(await this.landingForUser(req, res, user.id, 'google'));
  }

  async loginWithMicrosoft(req: express.Request, res: express.Response) {
    console.debug('Login with microsoft');
    if (!takeOAuthState(req, res, MICROSOFT_STATE_COOKIE, req.query.state)) {
      return this.#refuseUnboundCallback(req, res, {
        surface: 'oauth_microsoft',
        stateCookie: MICROSOFT_STATE_COOKIE,
        signInAgain: '/login?error=microsoft_signin_expired',
      });
    }
    const { code } = req.query;
    if (!code) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_microsoft',
        code: 'oauth_cancelled',
      });
      return res.redirect('/login?error=microsoft_signin_failed');
    }

    const loginRequest = await this.authService.loginWithMicrosoft(
      code as string
    );
    if (!loginRequest) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_microsoft',
        code: 'oauth_token_exchange_failed',
      });
      return res.redirect('/login?error=microsoft_signin_failed');
    }

    const { subject, email, name, emailVerified } = loginRequest;
    const oauthIdentitiesRepo = new OauthIdentitiesRepository(this.db);
    const existingIdentity = await oauthIdentitiesRepo.findByProviderAndSubject(
      'microsoft',
      subject
    );

    let user = existingIdentity
      ? await this.userService.getUserById(existingIdentity.user_id.toString())
      : null;
    let isNewUser = false;

    if (!user) {
      if (!email) {
        await this.recordError?.execute({
          userId: null,
          surface: 'oauth_microsoft',
          code: 'oauth_email_missing',
        });
        return res.redirect('/login?error=microsoft_signin_failed');
      }
      if (!emailVerified) {
        await this.recordError?.execute({
          userId: null,
          surface: 'oauth_microsoft',
          code: 'oauth_email_not_verified',
        });
        return res.redirect('/login?error=microsoft_signin_failed');
      }
      const existingByEmail = await this.userService.getUserFrom(email);
      if (existingByEmail) {
        await oauthIdentitiesRepo.link(
          'microsoft',
          subject,
          existingByEmail.id
        );
        user = existingByEmail;
      } else {
        if (normalizeEmail(email) == null) {
          return this.#refuseNonEmailSignup(res, 'oauth_microsoft');
        }
        const hashedPassword =
          await this.authService.getHashPassword(getRandomUUID());
        await this.userService.registerVerifiedIdentity(
          name ?? email,
          hashedPassword,
          email,
          readFirstTouchCookie(req).signupOrigin ?? 'microsoft',
          {
            method: 'microsoft',
            anonymousId: readAnalyticsAnonId(req),
            referrer: readFirstTouchCookie(req).signupReferrer,
            attribution: readAdClickCookie(req),
            ...readGaMeasurement(req),
          }
        );
        user = await this.userService.getUserFrom(email);
        isNewUser = true;
        if (user) {
          await oauthIdentitiesRepo.link('microsoft', subject, user.id);
        }
      }
    }

    if (!user) {
      console.info('Failed to create user');
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_microsoft',
        code: 'oauth_user_creation_failed',
      });
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }

    if (isNewUser) {
      try {
        const country = extractCountryFromRequest(req);
        if (country != null) {
          await new UsersRepository(this.db).setSignupCountryIfMissing(
            user.id,
            country
          );
        }
      } catch {
        // country capture is best-effort
      }
    }

    if (!isNewUser) recordUnverifiedSignin(user, 'microsoft');
    await this.userService.markEmailVerified(user.id.toString(), 'microsoft');

    const token = await this.authService.newJWTToken(
      user.id,
      sessionClientOfSignIn(req.headers)
    );
    if (!token) {
      console.info('Failed to create token');
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }
    await this.authService.persistToken(token, user.id.toString());
    await this.userService.updateLastLoginAt(user.id.toString());
    res.cookie('token', token, sessionCookieOptions());
    res
      .status(200)
      .redirect(await this.landingForUser(req, res, user.id, 'microsoft'));
  }

  async loginWithApple(req: express.Request, res: express.Response) {
    const { code, state } = req.body as { code?: string; state?: string };
    const stateCookie = req.cookies?.apple_login_state as string | undefined;

    if (!stateCookie || !state || state !== stateCookie) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple',
        code: 'oauth_state_mismatch',
        context: {
          hadStateCookie: stateCookie != null,
          hadStateParam: state != null,
          userAgent: req.headers?.['user-agent'] ?? null,
        },
      });
      return res.redirect('/login');
    }
    res.clearCookie('apple_login_state');

    if (!code) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple',
        code: 'oauth_cancelled',
      });
      return res.redirect('/login');
    }

    const loginRequest = await this.authService.loginWithApple(code);
    if (!loginRequest.ok) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple',
        code: 'oauth_token_exchange_failed',
        context: {
          reason: loginRequest.reason,
          message: loginRequest.message,
          userAgent: req.headers?.['user-agent'] ?? null,
        },
      });
      return res.redirect('/login');
    }

    const { subject, email, refreshToken } = loginRequest;
    const rawName = this.parseAppleName(req.body);
    const result = await this.#upsertAppleUser({
      subject,
      email,
      rawName,
      refreshToken,
      req,
      client: sessionClientOfSignIn(req.headers),
    });

    if (result === 'email_missing') {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple',
        code: 'oauth_email_missing',
      });
      return res.redirect('/login');
    }
    if (result === 'email_invalid') {
      return this.#refuseNonEmailSignup(res, 'oauth_apple');
    }
    if (result === 'user_creation_failed') {
      console.info('Failed to create user');
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple',
        code: 'oauth_user_creation_failed',
      });
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }
    if (result === 'token_failed') {
      console.info('Failed to create token');
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }

    res.cookie('token', result.token, sessionCookieOptions());
    return res
      .status(200)
      .redirect(await this.landingForUser(req, res, result.user.id, 'apple'));
  }

  async loginWithAppleNative(req: express.Request, res: express.Response) {
    const body = req.body as {
      identityToken?: string;
      email?: string;
      fullName?: { givenName?: string; familyName?: string };
    };

    if (!body.identityToken) {
      return res.status(400).json({ error: 'missing_identity_token' });
    }

    const validated = await this.authService.verifyAppleIdentityToken(
      body.identityToken
    );
    if (!validated.ok) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_apple_native',
        code:
          validated.reason === 'email_not_verified'
            ? 'oauth_email_not_verified'
            : 'invalid_identity_token',
      });
      return res.status(401).json({ error: validated.reason });
    }

    const { subject, email } = validated;
    const rawName = this.parseNativeAppleName(body.fullName);
    const result = await this.#upsertAppleUser({
      subject,
      email,
      rawName,
      req,
      client: 'app',
    });

    if (result === 'email_missing') {
      return res.status(401).json({ error: 'email_required_for_new_account' });
    }
    if (result === 'user_creation_failed' || result === 'email_invalid') {
      return res.status(401).json({ error: 'user_creation_failed' });
    }
    if (result === 'token_failed') {
      return res.status(500).json({ error: 'token_failed' });
    }

    res.cookie('token', result.token, sessionCookieOptions());
    return res.status(200).json({ ok: true });
  }

  async #upsertAppleUser({
    subject,
    email,
    rawName,
    refreshToken,
    req,
    client,
  }: {
    subject: string;
    email: string | undefined;
    rawName: string | undefined;
    refreshToken?: string;
    req: express.Request;
    client: SessionClient;
  }): Promise<
    | { user: { id: number; email?: string }; token: string }
    | 'email_missing'
    | 'email_invalid'
    | 'user_creation_failed'
    | 'token_failed'
  > {
    const oauthIdentitiesRepo = new OauthIdentitiesRepository(this.db);
    const existingIdentity = await oauthIdentitiesRepo.findByProviderAndSubject(
      'apple',
      subject
    );

    let user = existingIdentity
      ? await this.userService.getUserById(existingIdentity.user_id.toString())
      : null;
    let isNewUser = false;

    if (existingIdentity && refreshToken) {
      await oauthIdentitiesRepo.updateRefreshToken(
        'apple',
        subject,
        refreshToken
      );
    }

    if (!user) {
      if (!email) {
        return 'email_missing';
      }
      const existingByEmail = await this.userService.getUserFrom(email);
      if (existingByEmail) {
        await oauthIdentitiesRepo.link(
          'apple',
          subject,
          existingByEmail.id,
          refreshToken
        );
        user = existingByEmail;
      } else {
        if (normalizeEmail(email) == null) {
          return 'email_invalid';
        }
        const hashedPassword =
          await this.authService.getHashPassword(getRandomUUID());
        await this.userService.registerVerifiedIdentity(
          rawName ?? email,
          hashedPassword,
          email,
          readFirstTouchCookie(req).signupOrigin ?? 'apple',
          {
            method: 'apple',
            anonymousId: readAnalyticsAnonId(req),
            referrer: readFirstTouchCookie(req).signupReferrer,
            attribution: readAdClickCookie(req),
            ...readGaMeasurement(req),
          }
        );
        user = await this.userService.getUserFrom(email);
        isNewUser = true;
        if (user) {
          await oauthIdentitiesRepo.link(
            'apple',
            subject,
            user.id,
            refreshToken
          );
          if (rawName) {
            await new UsersRepository(this.db).updateName(user.id, rawName);
          }
        }
      }
    }

    if (!user) {
      return 'user_creation_failed';
    }

    if (isNewUser) {
      try {
        const country = extractCountryFromRequest(req);
        if (country != null) {
          await new UsersRepository(this.db).setSignupCountryIfMissing(
            user.id,
            country
          );
        }
      } catch {
        // country capture is best-effort
      }
    }

    if (!isNewUser) recordUnverifiedSignin(user, 'apple');
    await this.userService.markEmailVerified(user.id.toString(), 'apple');

    const token = await this.authService.newJWTToken(user.id, client);
    if (!token) {
      return 'token_failed';
    }

    await this.authService.persistToken(token, user.id.toString());
    await this.userService.updateLastLoginAt(user.id.toString());

    return { user, token };
  }

  private parseAppleName(
    body: Record<string, string | undefined>
  ): string | undefined {
    const userField = body.user;
    if (!userField) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(userField) as {
        name?: { firstName?: string; lastName?: string };
      };
      const first =
        typeof parsed?.name?.firstName === 'string'
          ? parsed.name.firstName.trim()
          : '';
      const last =
        typeof parsed?.name?.lastName === 'string'
          ? parsed.name.lastName.trim()
          : '';
      const full = `${first} ${last}`.trim().slice(0, 200);
      return full.length > 0 ? full : undefined;
    } catch {
      return undefined;
    }
  }

  private parseNativeAppleName(
    fullName: { givenName?: string; familyName?: string } | undefined
  ): string | undefined {
    if (!fullName) {
      return undefined;
    }
    const first =
      typeof fullName.givenName === 'string' ? fullName.givenName.trim() : '';
    const last =
      typeof fullName.familyName === 'string' ? fullName.familyName.trim() : '';
    const full = `${first} ${last}`.trim().slice(0, 200);
    return full.length > 0 ? full : undefined;
  }

  async loginWithNotion(req: express.Request, res: express.Response) {
    if (
      !takeOAuthState(
        req,
        res,
        NOTION_STATE_COOKIE,
        notionLoginNonce(req.query.state)
      )
    ) {
      return this.#refuseUnboundCallback(req, res, {
        surface: 'oauth_notion',
        stateCookie: NOTION_STATE_COOKIE,
        signInAgain: '/login?error=notion_signin_expired',
      });
    }
    const { code } = req.query;
    if (!code) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_notion',
        code: 'oauth_cancelled',
      });
      return res.redirect('/login?error=notion_cancelled');
    }

    const loginRequest = await this.authService.loginWithNotion(code as string);
    if (!loginRequest) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_notion',
        code: 'oauth_token_exchange_failed',
      });
      return res.redirect('/login?error=notion_cancelled');
    }

    const { email, name, emailVerified, accessData } = loginRequest;
    if (!emailVerified) {
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_notion',
        code: 'oauth_email_not_verified',
      });
      return res.redirect('/login?error=notion_email_unverified');
    }
    let user = await this.userService.getUserFrom(email);
    const isNewUser = !user;
    if (!user) {
      if (normalizeEmail(email) == null) {
        return this.#refuseNonEmailSignup(res, 'oauth_notion');
      }
      const hashedPassword =
        await this.authService.getHashPassword(getRandomUUID());
      await this.userService.registerVerifiedIdentity(
        name,
        hashedPassword,
        email,
        readFirstTouchCookie(req).signupOrigin ?? 'notion_oauth',
        {
          method: 'notion_oauth',
          anonymousId: readAnalyticsAnonId(req),
          referrer: readFirstTouchCookie(req).signupReferrer,
          attribution: readAdClickCookie(req),
          ...readGaMeasurement(req),
        }
      );
      user = await this.userService.getUserFrom(email);
    }
    if (isNewUser && user) {
      const country = extractCountryFromRequest(req);
      if (country != null) {
        await new UsersRepository(this.db).setSignupCountryIfMissing(
          user.id,
          country
        );
      }
    }

    if (!user) {
      console.info('Failed to create user from Notion login');
      await this.recordError?.execute({
        userId: null,
        surface: 'oauth_notion',
        code: 'oauth_user_creation_failed',
      });
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }

    if (!isNewUser) recordUnverifiedSignin(user, 'notion');
    await this.userService.markEmailVerified(user.id.toString(), 'notion');

    const token = await this.authService.newJWTToken(
      user.id,
      sessionClientOfSignIn(req.headers)
    );
    if (!token) {
      console.info('Failed to create token for Notion login');
      return res
        .status(400)
        .send('Unknown error. Please try again or register a new account.');
    }

    await this.authService.persistToken(token, user.id.toString());
    await this.userService.updateLastLoginAt(user.id.toString());

    const notionRepository = new NotionRepository(this.db);
    await notionRepository.saveNotionToken(user.id, accessData, hashToken);

    res.cookie('token', token, sessionCookieOptions());
    const mcpReturn = takeMcpLoginReturn(req, res);
    const loginReturn = takeLoginReturn(req, res);
    if (mcpReturn == null && loginReturn != null) {
      logLoginReturnUsed(loginReturn, 'notion');
    }
    return res.status(200).redirect(mcpReturn ?? loginReturn ?? '/notion');
  }

  async requestMagicLink(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const { email, purpose: rawPurpose } = req.body;
    const purpose = rawPurpose ?? 'login';
    const redirect = markConnectorReturn(
      sanitizeRelativeRedirect(req.body?.redirect)
    );

    if (
      email == null ||
      typeof email !== 'string' ||
      email.trim().length === 0
    ) {
      return res.status(400).json({ message: 'Email is required' });
    }
    if (purpose !== 'login' && purpose !== 'password_reset') {
      return res.status(400).json({ message: 'Invalid purpose' });
    }
    const normalizedEmail = normalizeEmail(email);
    if (normalizedEmail == null) {
      console.info('password_reset.magic_link', {
        outcome: 'invalid_email',
        purpose,
      });
      return res.status(400).json({
        message: 'Enter a full email address, like name@example.com.',
        code: 'invalid_email',
      });
    }

    if (
      !this.#magicLinkRequestLimiter.check(
        hashIp(ipRateLimitBucket(resolveClientIp(req)))
      )
    ) {
      console.info('password_reset.magic_link', {
        outcome: 'ip_rate_limited',
        purpose,
      });
      return res.status(429).json(MAGIC_LINK_NETWORK_LIMITED);
    }

    let started: StartedMagicLink;
    try {
      requireMagicLinkSecret();
      started = await this.userService.startMagicLink(
        normalizedEmail,
        purpose,
        readFirstTouchCookie(req).signupOrigin,
        redirect,
        {
          anonymousId: readAnalyticsAnonId(req),
          referrer: readFirstTouchCookie(req).signupReferrer,
          attribution: readAdClickCookie(req),
          ...readGaMeasurement(req),
        }
      );
    } catch (error) {
      return next(error);
    }
    rememberMagicLinkBinding(req, res, started.token);
    if (started.suppressed) {
      return res.status(200).json({ message: 'suppressed', suppressed: true });
    }
    return res.status(200).json({ message: 'ok' });
  }

  async verifyEmail(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const { token } = req.params;
    const sessionUser = await this.authService.getUserFrom(req.cookies?.token);
    const base = sessionUser ? '/account' : '/login';

    if (token == null || token.length === 0) {
      return res.redirect(`${base}?verify_error=expired`);
    }

    try {
      const result =
        await this.userService.consumeEmailVerificationToken(token);
      if (result?.purpose !== 'verify_email') {
        return res.redirect(`${base}?verify_error=expired`);
      }
      const userId = result.userId.toString();
      const endedEarlierAccess = await this.userService.markEmailVerified(
        userId,
        'email_link'
      );
      const signedOutByConfirmation =
        endedEarlierAccess === true && sessionUser?.id?.toString() === userId;
      return res.redirect(
        `${signedOutByConfirmation ? '/login' : base}?verified=1`
      );
    } catch (error) {
      console.error('Email verification failed:', error);
      next(error);
    }
  }

  async verifyMagicLink(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    const { token } = req.params;
    if (token == null || token.length === 0) {
      return res.status(400).json({ message: 'Token is required' });
    }

    try {
      requireMagicLinkSecret();
      const pending = await this.userService.peekMagicToken(token);
      if (pending == null) {
        return await this.#refuseSpentMagicLink(req, res, token, req.query);
      }
      if (isPrefetchRequest(req)) {
        logMagicLink('prefetch_ignored', pending);
        return await this.#askToConfirmMagicLink(res, pending);
      }
      if (isBoundToThisBrowser(req, token)) {
        return await this.#redeemMagicLink(req, res, token, {
          via: 'signed_in_direct',
          redirect: req.query?.redirect,
        });
      }
      logMagicLink('confirm_shown', pending);
      return await this.#askToConfirmMagicLink(res, pending);
    } catch (error) {
      console.error('Magic link verification failed:', error);
      next(error);
    }
  }

  async confirmMagicLink(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    if (!isSameOriginJsonRequest(req)) {
      return res
        .status(403)
        .json({ message: 'Open the link from your email.' });
    }
    const network = hashIp(ipRateLimitBucket(resolveClientIp(req)));
    if (!this.#magicConfirmLimiter.check(network)) {
      return res
        .status(429)
        .json({ message: 'Too many attempts. Try again in a few minutes.' });
    }
    const token = req.body?.token;
    if (typeof token !== 'string' || token.length === 0) {
      return res.status(400).json({ message: 'Token is required' });
    }

    try {
      requireMagicLinkSecret();
      return await this.#redeemMagicLink(req, res, token, {
        via: 'confirmed',
        redirect: req.body?.redirect,
      });
    } catch (error) {
      console.error('Magic link confirmation failed:', error);
      next(error);
    }
  }

  // A request answers before its account work runs, so without a per-network
  // budget one client could queue that work for any number of addresses. 60 per
  // 15 minutes lets a class of 30 behind one school NAT each ask twice.
  readonly #magicLinkRequestLimiter = new InMemoryRateLimiter({
    windowMs: 15 * 60 * 1000,
    perKeyMax: 60,
    globalMax: Number.POSITIVE_INFINITY,
  });

  readonly #passwordLoginThrottle = new PasswordLoginThrottle();

  // Keyed per network (IPv6 /64, IPv4 address) with no global cap: tokens are
  // 512-bit, so guessing is not the threat, and a shared cap would let one
  // network block every other-device sign-in for the window.
  readonly #magicConfirmLimiter = new InMemoryRateLimiter({
    windowMs: 15 * 60 * 1000,
    perKeyMax: 10,
    globalMax: Number.POSITIVE_INFINITY,
  });

  async #askToConfirmMagicLink(
    res: express.Response,
    pending: MagicTokenClaim
  ) {
    if (pending.purpose !== 'login' && pending.purpose !== 'password_reset') {
      return res.status(400).json(MAGIC_LINK_EXPIRED);
    }
    const user = await this.userService.getUserById(pending.userId.toString());
    if (user?.email == null) {
      return res.status(400).json(MAGIC_LINK_EXPIRED);
    }
    return res.status(MAGIC_LINK_CONFIRM_NEEDED).json({
      message: 'Open the link in your email again to finish signing in.',
      confirm: true,
      purpose: pending.purpose,
      email: maskEmail(user.email),
    });
  }

  async #refuseSpentMagicLink(
    req: express.Request,
    res: express.Response,
    token: string,
    input: { redirect?: unknown } | undefined
  ) {
    const owner = await this.userService.findSpentMagicTokenOwner(token);
    if (owner != null) {
      const signedIn = await this.#sessionUser(req.cookies?.token);
      if (signedIn != null && Number(signedIn.id) === owner) {
        logMagicLink('already_signed_in', { userId: owner });
        const redirect = sanitizeRelativeRedirect(input?.redirect);
        const answer = {
          message: "You're already signed in. Open 2anki to continue.",
          signedIn: true,
        };
        return res
          .status(MAGIC_LINK_ALREADY_SIGNED_IN)
          .json(redirect == null ? answer : { ...answer, redirect });
      }
    }
    logMagicLink(owner == null ? 'invalid' : 'spent', { userId: owner });
    return res.status(400).json(MAGIC_LINK_EXPIRED);
  }

  async #redeemMagicLink(
    req: express.Request,
    res: express.Response,
    token: string,
    options: { via: 'signed_in_direct' | 'confirmed'; redirect: unknown }
  ) {
    const result = await this.userService.consumeMagicToken(token);
    if (result == null) {
      return this.#refuseSpentMagicLink(req, res, token, options);
    }
    if (options.via === 'signed_in_direct') {
      clearMagicLinkBinding(res);
    }
    logMagicLink(options.via, result);

    if (result.purpose === 'login') {
      const user = await this.userService.getUserById(result.userId.toString());
      if (user == null) {
        return res.status(400).json(MAGIC_LINK_EXPIRED);
      }
      recordUnverifiedSignin(user, 'magic_link');
      // Before the new session exists: confirming an address can end the
      // sessions an unproven account already held.
      await this.userService.markEmailVerified(
        user.id.toString(),
        'magic_link'
      );
      const jwtToken = await this.authService.newJWTToken(
        user.id,
        sessionClientOfSignIn(req.headers)
      );
      await this.authService.persistToken(jwtToken, user.id.toString());
      await this.userService.updateLastLoginAt(user.id.toString());
      res.cookie('token', jwtToken, sessionCookieOptions());
      const mcpReturn = takeMcpLoginReturn(req, res);
      const redirect = sanitizeRelativeRedirect(options.redirect) ?? mcpReturn;
      return res.status(200).json(redirect == null ? {} : { redirect });
    }

    if (result.purpose === 'password_reset') {
      const user = await this.userService.getUserById(result.userId.toString());
      if (user == null) {
        return res.status(400).json(MAGIC_LINK_EXPIRED);
      }
      const resetToken = crypto.randomUUID();
      await this.userService.updateResetToken(user.id.toString(), resetToken);
      recordUnverifiedSignin(user, 'magic_link_reset');
      await this.userService.markEmailVerified(
        user.id.toString(),
        'magic_link_reset'
      );
      return res
        .status(200)
        .json({ purpose: 'password_reset', reset_token: resetToken });
    }

    return res.status(400).json(MAGIC_LINK_EXPIRED);
  }

  async markOnboarded(_req: express.Request, res: express.Response) {
    const { owner } = res.locals;
    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const repository = new UsersRepository(this.db);
    await repository.markOnboarded(owner);
    return res.status(204).end();
  }

  private hasExplicitRedirect(req: express.Request): boolean {
    const queryRedirect = req.query.redirect?.toString();
    const bodyRedirect =
      typeof req.body?.redirect === 'string' ? req.body.redirect : undefined;
    return (
      (queryRedirect != null && queryRedirect !== '') ||
      (bodyRedirect != null && bodyRedirect !== '')
    );
  }

  private async landingForUser(
    req: express.Request,
    res: express.Response,
    userId: number,
    via: LoginReturnMethod
  ): Promise<string> {
    const mcpReturn = takeMcpLoginReturn(req, res);
    const loginReturn = takeLoginReturn(req, res);
    if (this.hasExplicitRedirect(req)) {
      return getRedirect(req);
    }
    if (mcpReturn != null) {
      return mcpReturn;
    }
    if (loginReturn != null) {
      logLoginReturnUsed(loginReturn, via);
      return loginReturn;
    }
    return this.#signedInLanding(userId);
  }

  async #signedInLanding(userId: number): Promise<string> {
    const notionData = await new NotionRepository(this.db).getNotionData(
      userId
    );
    if (notionData != null) {
      return '/notion';
    }
    return '/upload';
  }
}

export default UsersController;
