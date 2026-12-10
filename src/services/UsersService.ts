import crypto from 'crypto';
import {
  adClickEventProps,
  type AdClickAttribution,
} from '../lib/attribution/adClick';
import bcrypt from 'bcryptjs';

import UsersRepository from '../data_layer/UsersRepository';
import Users from '../data_layer/public/Users';
import StorageHandler from '../lib/storage/StorageHandler';
import { UserDeletionService } from './UserDeletionService';
import AuthenticationService from './AuthenticationService';
import { IEmailService } from './EmailService/EmailService';
import type {
  IMagicTokenRepository,
  MagicTokenRecord,
} from '../data_layer/MagicTokenRepository';
import hashToken from '../lib/misc/hashToken';
import { isResetTokenLive } from '../lib/User/isResetTokenLive';
import { accountHasClaudeCardsByDefault } from '../lib/upload/claudeCardsDefault';
import { track } from './events/track';
import { sendSignUpEvent } from './GA4Service';
import { errorName } from '../lib/log/errorName';
import { normalizeEmail } from '../lib/email/isValidEmailShape';
import {
  isDisposableEmail,
  isDisposableEmailDomain,
} from '../lib/User/disposableEmail/isDisposableEmail';

// Who signed up how, threaded into the account_created event at the single
// creation choke point in register().
export interface RegisterTelemetry {
  method:
    | 'password'
    | 'google'
    | 'microsoft'
    | 'apple'
    | 'notion_oauth'
    | 'magic_link';
  anonymousId?: string | null;
  referrer?: string | null;
  attribution?: AdClickAttribution | null;
  gaClientId?: string;
  gaSessionId?: string;
}

// How an email came to be verified, threaded into the email_verified event at
// the single verification choke point in markEmailVerified().
export type EmailVerificationMethod =
  | 'password_reset'
  | 'google'
  | 'microsoft'
  | 'apple'
  | 'email_link'
  | 'magic_link'
  | 'magic_link_reset';

const PROVIDER_VERIFIED_METHODS: ReadonlySet<RegisterTelemetry['method']> =
  new Set(['google', 'apple', 'microsoft']);

function screensDisposableEmail(
  email: string,
  method: RegisterTelemetry['method'] | undefined
): Promise<boolean> {
  if (method != null && PROVIDER_VERIFIED_METHODS.has(method)) {
    return Promise.resolve(isDisposableEmailDomain(email));
  }
  return isDisposableEmail(email);
}

const MAGIC_LINK_RATE_LIMIT = 5;
const MAGIC_LINK_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAGIC_LINK_EXPIRY_MS = 15 * 60 * 1000;

export class MagicLinkRateLimitError extends Error {
  constructor() {
    super('Too many magic link requests');
    this.name = 'MagicLinkRateLimitError';
  }
}

export class MagicLinkSuppressedError extends Error {
  constructor() {
    super('Recipient address is on the suppression list');
    this.name = 'MagicLinkSuppressedError';
  }
}

class UsersService {
  constructor(
    private readonly repository: UsersRepository,
    private readonly emailService: IEmailService,
    private readonly magicTokenRepository?: IMagicTokenRepository
  ) {}

  updatePassword(password: string, resetToken: string) {
    return this.repository.updatePassword(password, resetToken);
  }

  updateResetToken(userId: string, resetToken: string) {
    return this.repository.updateResetToken(userId, resetToken);
  }

  async sendResetEmail(email: string, authService: AuthenticationService) {
    const user = await this.repository.getByEmail(email);
    if (!user?.id) {
      console.debug('no user found');
      return;
    }
    console.debug('user found');

    const resetToken = await this.getOrCreateResetToken(user, authService);
    await this.emailService.sendResetEmail(email, resetToken);
  }

  private async getOrCreateResetToken(
    user: Users,
    authService: AuthenticationService
  ) {
    // Reuse the outstanding token only while it is still inside its window.
    // A token that has expired (or predates the expiry column) must be
    // replaced, otherwise the user would be emailed a link the redeeming
    // query rejects and could never complete a reset.
    if (user.reset_token && isResetTokenLive(user)) {
      return user.reset_token;
    }
    const resetToken = authService.newResetToken();
    await this.repository.updateResetToken(user.id.toString(), resetToken);
    return resetToken;
  }

  // Resolves a reset token to its owner only while the token is still
  // redeemable. getByResetToken alone ignores the window, so callers that use
  // it for a privileged action would act on a token the redeem step refuses.
  async getUserByLiveResetToken(token: string): Promise<Users | null> {
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }
    const user = await this.repository.getByResetToken(token);
    if (!user || !isResetTokenLive(user)) {
      return null;
    }
    return user;
  }

  getUserFrom(email: string) {
    return this.repository.getByEmail(email);
  }

  async register(
    name: string,
    password: string,
    email: string,
    signupOrigin?: string | null,
    telemetry?: RegisterTelemetry
  ) {
    const normalizedEmail = email.toLowerCase();
    const trimmedName = name?.trim() ?? '';
    const resolvedName =
      trimmedName.length > 0 ? trimmedName : normalizedEmail.split('@')[0];
    const attribution = telemetry?.attribution ?? null;
    const inserted = await this.repository.createUserAndSeedFromTombstone(
      resolvedName,
      password,
      normalizedEmail,
      signupOrigin ?? null,
      attribution
    );
    // account_created must fire for EVERY creation path (password, all four
    // OAuth providers, magic-link) or the signup funnel undercounts — it sat
    // on the password path alone for months and missed ~84% of signups. The
    // event lives here, at the single choke point, so a new path can't forget.
    const userId = Number(inserted[0]?.id);
    if (Number.isFinite(userId)) {
      const disposableEmail = await this.flagDisposableEmail(
        userId,
        normalizedEmail,
        telemetry?.method
      );
      const props: Record<string, string | boolean> = {};
      if (signupOrigin != null) {
        props.signup_origin = signupOrigin;
      }
      if (telemetry?.referrer != null) {
        props.signup_referrer = telemetry.referrer;
      }
      props.method = telemetry?.method ?? 'unknown';
      props.disposable_address = disposableEmail;
      Object.assign(props, adClickEventProps(attribution ?? {}));
      track('account_created', {
        userId,
        anonymousId: telemetry?.anonymousId ?? null,
        props,
      });
      // GA4's recommended sign_up event, mirrored at the same choke point so a
      // new path can't forget it. Only when the visitor's GA client id reached
      // us under consent; fire-and-forget so a slow GA4 never delays signup.
      if (telemetry?.gaClientId != null) {
        void sendSignUpEvent({
          clientId: telemetry.gaClientId,
          sessionId: telemetry.gaSessionId,
          method: telemetry?.method ?? 'unknown',
        }).catch((error) => {
          console.error(
            `[ga4] failed to send sign_up event: ${errorName(error)}`
          );
        });
      }
    }
    return inserted;
  }

  // Sign-up is never refused: a throwaway address gets an account on the
  // signed-out card terms, and a failed write leaves it unflagged.
  private async flagDisposableEmail(
    userId: number,
    email: string,
    method: RegisterTelemetry['method'] | undefined
  ): Promise<boolean> {
    const disposable = await screensDisposableEmail(email, method);
    if (!disposable) return false;
    try {
      await this.repository.setDisposableEmail(userId, true);
      return true;
    } catch (error) {
      console.error(
        `[disposable-email] could not flag a new account: ${errorName(error)}`
      );
      return false;
    }
  }

  // Only for OAuth callbacks, whose provider asserted the email, and for
  // magic-link signup, which issues no session until the mailed link is
  // clicked. Two concurrent requests for one new account race the insert;
  // the loser adopts the row the winner created. The password path must keep
  // using register(), which throws, or a racing signup would be handed a
  // session for an account it did not create.
  async registerVerifiedIdentity(
    name: string,
    password: string,
    email: string,
    signupOrigin?: string | null,
    telemetry?: RegisterTelemetry
  ) {
    try {
      return await this.register(
        name,
        password,
        email,
        signupOrigin,
        telemetry
      );
    } catch (error) {
      if (isEmailTakenError(error)) {
        return [];
      }
      throw error;
    }
  }

  deleteUser(owner: any) {
    return new UserDeletionService(
      this.repository,
      new StorageHandler()
    ).deleteUser(owner);
  }

  getSubscriptionLinkedEmail(owner: string) {
    return this.repository.getSubscriptionLinkedEmail(owner);
  }

  async hasClaudeCardsByDefault(
    userId: number,
    paying: boolean
  ): Promise<boolean> {
    if (!paying) return false;
    const stored = await this.repository.getCardOptions(userId);
    return accountHasClaudeCardsByDefault(
      userId,
      paying,
      stored,
      this.repository
    );
  }

  getUserById(owner: string): Promise<Users> {
    return this.repository.getById(owner);
  }

  updateLastLoginAt(id: string) {
    return this.repository.updateLastLoginAt(id);
  }

  markAnkifyWelcomeSeen(owner: string) {
    return this.repository.markAnkifyWelcomeSeen(owner);
  }

  async markEmailVerified(userId: string, method: EmailVerificationMethod) {
    const result =
      method === 'password_reset'
        ? await this.repository.markEmailVerifiedAfterReset(userId)
        : await this.repository.markEmailVerified(userId);
    const numericUserId = Number(userId);
    if (Number.isFinite(numericUserId)) {
      track('email_verified', {
        userId: numericUserId,
        props: { method },
      });
    }
    return result;
  }

  async requestMagicLink(
    email: string,
    purpose: 'login' | 'password_reset',
    signupOrigin?: string | null,
    redirect?: string,
    telemetry?: Omit<RegisterTelemetry, 'method'>
  ): Promise<string | undefined> {
    if (this.magicTokenRepository == null) {
      return undefined;
    }
    const address = normalizeEmail(email);
    if (address == null) {
      console.info('password_reset.magic_link', {
        outcome: 'invalid_email',
        purpose,
      });
      return undefined;
    }
    let user = await this.repository.getByEmail(address);
    if (user?.id == null) {
      // A new visitor who picks "email me a sign-in link" is signing up — the
      // link email doubles as account creation, and clicking it both proves
      // mailbox ownership (verifyMagicLink marks the email verified) and logs
      // them in. Password resets stay a silent no-op: there is no account to
      // reset, and creating one there would mask the real situation.
      if (purpose !== 'login') {
        console.info('password_reset.magic_link', {
          outcome: 'unknown_email',
          purpose,
        });
        return undefined;
      }
      const placeholderPassword = bcrypt.hashSync(crypto.randomUUID(), 12);
      await this.registerVerifiedIdentity(
        '',
        placeholderPassword,
        address,
        signupOrigin ?? 'magic_link',
        { method: 'magic_link', ...telemetry }
      );
      user = await this.repository.getByEmail(address);
      if (user?.id == null) {
        console.info('password_reset.magic_link', {
          outcome: 'signup_failed',
          purpose,
        });
        return undefined;
      }
      console.info('password_reset.magic_link', {
        outcome: 'account_created',
        purpose,
        user_id_hash: hashToken(String(user.id)),
      });
    }
    const userIdHash = hashToken(String(user.id));
    const oneHourAgo = new Date(Date.now() - MAGIC_LINK_RATE_WINDOW_MS);
    const recentCount = await this.magicTokenRepository.countRecentByOwner(
      user.id,
      oneHourAgo
    );
    if (recentCount >= MAGIC_LINK_RATE_LIMIT) {
      console.info('password_reset.magic_link', {
        outcome: 'rate_limited',
        purpose,
        user_id_hash: userIdHash,
      });
      throw new MagicLinkRateLimitError();
    }
    const token = crypto.randomBytes(64).toString('hex');
    const expiresAt = new Date(Date.now() + MAGIC_LINK_EXPIRY_MS);
    await this.magicTokenRepository.create(token, user.id, purpose, expiresAt);
    let sendResult;
    try {
      sendResult = await this.emailService.sendMagicLinkEmail(
        address,
        token,
        purpose,
        redirect
      );
    } catch (error) {
      console.info('password_reset.magic_link', {
        outcome: 'send_failed',
        purpose,
        user_id_hash: userIdHash,
        error: error instanceof Error ? error.constructor.name : 'UnknownError',
      });
      throw error;
    }
    if (sendResult.suppressed) {
      console.info('password_reset.magic_link', {
        outcome: 'suppressed',
        purpose,
        user_id_hash: userIdHash,
      });
      throw new MagicLinkSuppressedError();
    }
    console.info('password_reset.magic_link', {
      outcome: 'sent',
      purpose,
      user_id_hash: userIdHash,
    });
    return token;
  }

  async verifyMagicToken(
    token: string
  ): Promise<{ userId: number; purpose: string } | null> {
    if (this.magicTokenRepository == null) {
      return null;
    }
    const record = await this.magicTokenRepository.findValidToken(token);
    if (record == null) {
      return null;
    }
    await this.magicTokenRepository.markUsed(token);
    return { userId: record.owner, purpose: record.purpose };
  }

  async peekMagicToken(token: string): Promise<MagicTokenClaim | null> {
    const record = await this.magicTokenRepository?.findValidToken(token);
    return record == null ? null : toClaim(record);
  }

  async consumeMagicToken(token: string): Promise<MagicTokenClaim | null> {
    const record = await this.magicTokenRepository?.consumeValidToken(token);
    return record == null ? null : toClaim(record);
  }

  async findSpentMagicTokenOwner(token: string): Promise<number | null> {
    const record = await this.magicTokenRepository?.findByToken(token);
    return record?.used_at == null ? null : record.owner;
  }
}

export interface MagicTokenClaim {
  userId: number;
  purpose: string;
}

function toClaim(record: MagicTokenRecord): MagicTokenClaim {
  return { userId: record.owner, purpose: record.purpose };
}

function isEmailTakenError(error: unknown): boolean {
  const pgErr = error as { code?: string; constraint?: string };
  return pgErr?.code === '23505' && pgErr.constraint === 'users_email_unique';
}

export default UsersService;
