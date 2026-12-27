import { Knex } from 'knex';
import type { AdClickAttribution } from '../lib/attribution/adClick';

import Users from './public/Users';
import Subscriptions from './public/Subscriptions';
import { isNewMonth } from '../lib/User/isNewMonth';
import { startOfMonthUtc } from '../lib/User/startOfMonthUtc';
import { retiredPassword } from '../lib/User/retiredPassword';
import DeletedUserUsageRepository from './DeletedUserUsageRepository';
import { emailHash } from '../lib/emailHash';
import hmacToken from '../lib/misc/hmacToken';
import {
  accountHoldsAddress,
  addressCarriesPlan,
  addressHasLinkedPlan,
  payerAddressIsProven,
} from '../lib/subscriptions/payerAddressProof';
import {
  hasAnkifyAccess,
  type AnkifyAccessSubscription,
} from '../lib/ankify/access';
import { UserPassRepository } from './UserPassRepository';
import { REFUNDED_PAYMENT_INTENTS_TABLE } from './RefundedPaymentIntentsRepository';
import type { SignupCountryCount } from '../types/ops/BusinessMetrics';

export type { SignupCountryCount };

// Matches the magic-link window in MagicTokenRepository.
export interface LifetimePayerAccount {
  id: number;
  email: string | null;
  stripeCustomerId: string | null;
  patreon: boolean;
}

export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

const NOTION_SIGNUP_ORIGIN = 'notion_oauth';

const PLANS_READ_BY_ADDRESS: AnkifyAccessSubscription[] = [];

interface FirstProofAccount {
  id: number;
  email: string;
  password: string | null;
}

export type EmailChangeResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_token' | 'email_taken' };

class EmailAlreadyInUseError extends Error {}
class EmailChangeTokenInvalidError extends Error {}

export interface ISignupCountryRepository {
  countBySignupCountry(
    since: Date,
    limit: number
  ): Promise<SignupCountryCount[]>;
}

export interface IUserSignupCountsRepository {
  countTotalUsers(): Promise<number>;
  countSignupsSince(since: Date): Promise<number>;
}

function toDateOrNull(value: Date | string | number | null): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

const CLEARED_RESET_TOKEN = {
  reset_token: null,
  reset_token_expires_at: null,
};

class UsersRepository {
  table: string;
  private deletedUserUsage: DeletedUserUsageRepository;

  constructor(
    private database: Knex,
    deletedUserUsage?: DeletedUserUsageRepository
  ) {
    this.database = database;
    this.table = 'users';
    this.deletedUserUsage =
      deletedUserUsage ?? new DeletedUserUsageRepository(database);
  }

  async getById(id: string): Promise<Users> {
    const user = await this.database.table(this.table).where({ id }).first();
    return user;
  }

  async getCardOptions(id: string | number): Promise<unknown> {
    const row = await this.database(this.table)
      .select('card_options')
      .where({ id })
      .first();
    return row?.card_options ?? null;
  }

  buildLatestAiToggleEventQuery(userId: number) {
    return this.database('events')
      .select('name')
      .where('user_id', userId)
      .whereIn('name', ['upload_ai_turned_on', 'upload_ai_turned_off'])
      .orderBy([
        { column: 'created_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .first();
  }

  async latestAiToggleEventName(userId: number): Promise<string | null> {
    const row = (await this.buildLatestAiToggleEventQuery(userId)) as
      | { name: string }
      | undefined;
    return row?.name ?? null;
  }

  async getEmailAddressById(
    id: number
  ): Promise<{ email: string; emailVerified: boolean } | null> {
    const row = await this.database(this.table)
      .where({ id })
      .first<{ email: string; email_verified: boolean | number } | undefined>(
        'email',
        'email_verified'
      );
    if (row == null) {
      return null;
    }
    return { email: row.email, emailVerified: Boolean(row.email_verified) };
  }

  async getEmailById(id: string | number): Promise<string | undefined> {
    const row = await this.database(this.table)
      .where({ id })
      .returning(['email'])
      .first();
    return row?.email;
  }

  private redeemResetTokenQuery(
    db: Knex,
    hashPassword: string,
    resetTokenHash: string
  ) {
    return db(this.table)
      .where({ reset_token: resetTokenHash })
      .whereNotNull('reset_token_expires_at')
      .where('reset_token_expires_at', '>', db.fn.now())
      .whereNull('reset_token_used_at')
      .update({
        password: hashPassword,
        reset_token: null,
        reset_token_used_at: db.fn.now(),
      });
  }

  getByResetToken(token: string) {
    return this.database(this.table)
      .where({ reset_token: hmacToken(token) })
      .first();
  }

  getByEmail(email: string) {
    return this.database(this.table)
      .whereRaw('LOWER(TRIM(email)) = LOWER(?)', [email.trim()])
      .first();
  }

  buildFoldedLoginIdentifierQuery(email: string) {
    return this.database
      .select(
        this.database.raw('LOWER(?) AS folded_identifier', [email.trim()])
      )
      .first();
  }

  async foldedLoginIdentifier(email: string): Promise<string> {
    const row: { folded_identifier: string } | undefined =
      await this.buildFoldedLoginIdentifierQuery(email);
    return row?.folded_identifier ?? email.trim();
  }

  async getLanguageByEmail(email: string): Promise<string | null> {
    const row = await this.database(this.table)
      .whereRaw('LOWER(TRIM(email)) = LOWER(?)', [email.trim()])
      .select('language')
      .first();
    return row?.language ?? null;
  }

  buildUpdateResetTokenQuery(id: string, resetToken: string, expiresAt: Date) {
    return this.database(this.table)
      .where({ id })
      .update({
        reset_token: hmacToken(resetToken),
        reset_token_expires_at: expiresAt,
        reset_token_used_at: null,
      });
  }

  updateResetToken(
    id: string,
    resetToken: string,
    expiresAt: Date = new Date(Date.now() + RESET_TOKEN_TTL_MS)
  ) {
    return this.buildUpdateResetTokenQuery(id, resetToken, expiresAt);
  }

  createUser(
    name: string,
    password: string,
    email: string,
    signupOrigin?: string | null
  ) {
    return this.database(this.table)
      .insert({
        name,
        password,
        email,
        signup_origin: signupOrigin ?? null,
      })
      .returning(['id']);
  }

  setDisposableEmail(id: string | number, disposable: boolean) {
    return this.database(this.table)
      .where({ id })
      .update({ disposable_email: disposable });
  }

  buildUnflaggedAccountsPageQuery(afterId: number, limit: number) {
    return this.database(this.table)
      .select('id', 'email')
      .where('id', '>', afterId)
      .where('disposable_email', false)
      .orderBy('id', 'asc')
      .limit(limit);
  }

  async listUnflaggedAccounts(
    afterId: number,
    limit: number
  ): Promise<Array<{ id: number; email: string }>> {
    const rows = (await this.buildUnflaggedAccountsPageQuery(
      afterId,
      limit
    )) as Array<{ id: number | string; email: string }>;
    return rows.map((row) => ({ id: Number(row.id), email: row.email }));
  }

  buildFlagDisposableEmailQuery(ids: number[]) {
    return this.database(this.table)
      .whereIn('id', ids)
      .where('disposable_email', false)
      .update({ disposable_email: true });
  }

  async flagDisposableEmail(ids: number[]): Promise<number> {
    return Number(await this.buildFlagDisposableEmailQuery(ids));
  }

  private unconfirmedAccountsNotionProves() {
    return this.database(`${this.table} as u`)
      .join('notion_tokens as nt', 'nt.owner', 'u.id')
      .select('u.id')
      .where('u.email_verified', false)
      .where('u.signup_origin', NOTION_SIGNUP_ORIGIN)
      .whereRaw(
        "lower(trim(nt.notion_owner -> 'user' -> 'person' ->> 'email')) = lower(trim(u.email))"
      )
      .whereRaw(
        "nt.notion_owner -> 'user' -> 'person' ->> 'email_verified' = 'true'"
      )
      .whereNotExists(
        this.database('subscriptions as s')
          .select(this.database.raw('1'))
          .whereRaw('lower(trim(s.email)) = lower(trim(u.email))')
      )
      .whereNotExists(
        this.database('access_tokens as at')
          .select(this.database.raw('1'))
          .where('at.owner', this.database.ref('u.id'))
      )
      .whereNotExists(this.openRowsOf('mcp_access_tokens as mat', 'revoked_at'))
      .whereNotExists(
        this.openRowsOf('mcp_refresh_tokens as mrt', 'revoked_at')
      )
      .whereNotExists(
        this.openRowsOf('mcp_authorization_codes as mac', 'consumed_at')
      )
      .whereNotExists(
        this.openRowsOf('email_change_tokens as ect', 'consumed_at')
      );
  }

  private openRowsOf(tableWithAlias: string, closedAtColumn: string) {
    const alias = tableWithAlias.split(' as ')[1];
    return this.database(tableWithAlias)
      .select(this.database.raw('1'))
      .where(`${alias}.user_id`, this.database.ref('u.id'))
      .whereNull(`${alias}.${closedAtColumn}`);
  }

  buildNotionProvenAccountsPageQuery(afterId: number, limit: number) {
    return this.unconfirmedAccountsNotionProves()
      .where('u.id', '>', afterId)
      .orderBy('u.id', 'asc')
      .limit(limit);
  }

  async listNotionProvenAccounts(
    afterId: number,
    limit: number
  ): Promise<number[]> {
    const rows = (await this.buildNotionProvenAccountsPageQuery(
      afterId,
      limit
    )) as Array<{ id: number | string }>;
    return rows.map((row) => Number(row.id));
  }

  buildConfirmNotionProvenAccountsQuery(ids: number[]) {
    return this.database(this.table)
      .whereIn(
        'id',
        this.unconfirmedAccountsNotionProves().whereIn('u.id', ids)
      )
      .update({ email_verified: true });
  }

  async confirmNotionProvenAccounts(ids: number[]): Promise<number> {
    return Number(await this.buildConfirmNotionProvenAccountsQuery(ids));
  }

  async createUserAndSeedFromTombstone(
    name: string,
    password: string,
    email: string,
    signupOrigin?: string | null,
    signupAttribution?: AdClickAttribution | null,
    now: Date = new Date()
  ): Promise<Array<{ id: string | number }>> {
    return this.database.transaction(async (trx) => {
      const inserted = await trx(this.table)
        .insert({
          name,
          password,
          email,
          signup_origin: signupOrigin ?? null,
          signup_attribution:
            signupAttribution == null
              ? null
              : JSON.stringify(signupAttribution),
        })
        .returning(['id']);
      const id = inserted[0].id;
      await this.applyTombstoneSeed(id, email, now, trx);
      return inserted;
    });
  }

  private async applyTombstoneSeed(
    id: string | number,
    email: string,
    now: Date,
    trx: Knex.Transaction
  ) {
    const seed = await this.deletedUserUsage.consumeIfCurrentMonth(
      emailHash(email),
      now,
      trx
    );
    if (!seed) return;
    await trx(this.table)
      .where({ id })
      .update({
        cards_used_this_month: seed.cards_used_this_month,
        cards_month_started_at: seed.cards_month_started_at ?? now,
        pdf_prints_this_month: seed.pdf_prints_this_month,
        prints_month_started_at: seed.prints_month_started_at ?? now,
      });
  }

  async deleteUser(owner: string) {
    const ownerTables = [
      'access_tokens',
      'favorites',
      'jobs',
      'notion_tokens',
      'settings',
      'templates',
      'uploads',
      'blocks',
      'dropbox_uploads',
      'google_drive_uploads',
      'cancellation_feedback',
      'emoji_feedback',
    ];
    // Email-log tables key on the raw address, not the user id; hashed tables
    // (suppression_events, deleted_user_usage, claim audit hashes) are
    // pseudonymized on purpose and stay. emoji_feedback carries both an owner
    // (when the rater was signed in) and the address they left, so it is purged
    // by owner above and by email here.
    const emailTables: Array<[string, string]> = [
      ['feedback', 'email'],
      ['emoji_feedback', 'email'],
      ['abandoned_checkout_recovery_emails', 'user_email'],
    ];
    return this.database.transaction(async (trx) => {
      const email = await this.snapshotUsageForTombstone(owner, trx);
      if (email != null) {
        const normalized = email.toLowerCase();
        for (const [tableName, column] of emailTables) {
          await trx(tableName)
            .whereRaw('lower(??) = ?', [column, normalized])
            .del();
        }
        // subscriptions.email is the Stripe payer, linked_email the account
        // the entitlement was granted to — often different people. Deleting on
        // the payer address alone would revoke a live third party's paid
        // access, so a payer-matched row is only purged when it is unlinked or
        // linked back to this same user. A warning notice is keyed on the
        // address the warning went to, which for every row this user owns is
        // the account address. Older notices were keyed on the payer; a payer
        // address can now be another account's recipient key, so those are
        // only purged once their resume date has passed and no warning hangs
        // on them.
        const ownedSubscriptionEmails = trx('subscriptions')
          .where((qb) =>
            qb
              .whereRaw('lower(email) = ?', [normalized])
              .whereRaw('(linked_email is null or lower(linked_email) = ?)', [
                normalized,
              ])
          )
          .orWhereRaw('lower(linked_email) = ?', [normalized])
          .select('email');
        await this.deletePauseNoticesForAccountQuery(
          trx,
          normalized,
          ownedSubscriptionEmails,
          new Date()
        );
        await trx('subscriptions')
          .where((qb) =>
            qb
              .whereRaw('lower(email) = ?', [normalized])
              .whereRaw('(linked_email is null or lower(linked_email) = ?)', [
                normalized,
              ])
          )
          .orWhereRaw('lower(linked_email) = ?', [normalized])
          .del();
      }
      for (const tableName of ownerTables) {
        await trx(tableName).where({ owner }).del();
      }
      await trx(this.table).where({ id: owner }).del();
    });
  }

  deletePauseNoticesForAccountQuery(
    executor: Knex | Knex.Transaction,
    normalizedEmail: string,
    ownedSubscriptionEmails: Knex.QueryBuilder,
    now: Date
  ) {
    return executor('pause_resume_warning_notices')
      .whereRaw('lower(subscription_email) = ?', [normalizedEmail])
      .orWhere((legacy) =>
        legacy
          .whereIn('subscription_email', ownedSubscriptionEmails)
          .where('resumes_at', '<', now)
      )
      .del();
  }

  // A warning notice is keyed on the address it went to. Once no subscription
  // sends to an address any more, its notice dedupes nothing and would outlive
  // a later account deletion, which only knows the new address. An unproven
  // account leaves its own plan at the old address, so that row still sends
  // there and keeps its notice.
  forgetPauseNoticesForAddressQuery(
    executor: Knex | Knex.Transaction,
    address: string
  ) {
    const normalized = address.trim().toLowerCase();
    return executor('pause_resume_warning_notices')
      .whereRaw('lower(subscription_email) = ?', [normalized])
      .whereNotExists(
        executor('subscriptions')
          .select(executor.raw('1'))
          .whereRaw('lower(coalesce(linked_email, email)) = ?', [normalized])
      )
      .del();
  }

  private async snapshotUsageForTombstone(
    owner: string,
    trx: Knex.Transaction
  ): Promise<string | null> {
    const row = await trx(this.table)
      .where({ id: owner })
      .select(
        'email',
        'cards_used_this_month',
        'cards_month_started_at',
        'pdf_prints_this_month',
        'prints_month_started_at'
      )
      .first();
    if (!row?.email) return null;
    await this.deletedUserUsage.snapshot(
      emailHash(row.email),
      {
        cards_used_this_month: row.cards_used_this_month ?? 0,
        cards_month_started_at: row.cards_month_started_at ?? null,
        pdf_prints_this_month: row.pdf_prints_this_month ?? 0,
        prints_month_started_at: row.prints_month_started_at ?? null,
      },
      trx
    );
    return row.email as string;
  }

  changeEmailAndRelinkSubscriptions(
    currentEmail: string,
    newEmail: string,
    disposableEmail?: boolean
  ): Promise<void> {
    const current = currentEmail.trim();
    const next = newEmail.trim().toLowerCase();
    return this.database.transaction(async (trx) => {
      const updated: Array<{ id: number }> = await trx(this.table)
        .whereRaw('LOWER(TRIM(email)) = LOWER(?)', [current])
        .update({
          email: next,
          ...CLEARED_RESET_TOKEN,
          ...(disposableEmail == null
            ? {}
            : { disposable_email: disposableEmail }),
        })
        .returning('id');
      const ownerIds = updated.map((row) => row.id);
      await this.spendUnusedMagicTokensQuery(trx, ownerIds);
      await trx('email_change_tokens')
        .whereIn('user_id', ownerIds)
        .whereNull('consumed_at')
        .update({ consumed_at: trx.fn.now() });
      await this.relinkSubscriptionsForEmailChangeQuery(trx, current, next);
      await this.forgetPauseNoticesForAddressQuery(trx, current);
    });
  }

  // Links already mailed to the old address must not outlive the address.
  spendUnusedMagicTokensQuery(
    executor: Knex | Knex.Transaction,
    owners: number[]
  ) {
    return executor('magic_tokens')
      .whereIn('owner', owners)
      .whereNull('used_at')
      .update({ used_at: executor.fn.now() });
  }

  relinkSubscriptionsOwnedByAccountQuery(
    executor: Knex | Knex.Transaction,
    oldEmail: string,
    newEmail: string
  ) {
    return executor('subscriptions')
      .whereRaw('LOWER(linked_email) = ?', [oldEmail.trim().toLowerCase()])
      .update({ linked_email: newEmail.trim().toLowerCase() });
  }

  // Move the rows the old address receives: those linked to it, and its own
  // plans that link to nobody else. A plan it pays for someone else stays with
  // that person (#5180).
  relinkSubscriptionsForEmailChangeQuery(
    executor: Knex | Knex.Transaction,
    oldEmail: string,
    newEmail: string
  ) {
    const old = oldEmail.trim().toLowerCase();
    return executor('subscriptions')
      .whereRaw(
        'LOWER(linked_email) = ? OR (LOWER(email) = ? AND linked_email IS NULL)',
        [old, old]
      )
      .update({ linked_email: newEmail.trim().toLowerCase() });
  }

  async applyEmailChange(params: {
    userId: number;
    newEmail: string;
    tokenId: number;
    disposableEmail?: boolean;
    now?: Date;
  }): Promise<EmailChangeResult> {
    const now = params.now ?? new Date();
    const nextEmail = params.newEmail.trim().toLowerCase();
    try {
      await this.database.transaction(async (trx) => {
        const user = await trx(this.table)
          .where({ id: params.userId })
          .forUpdate()
          .first();
        if (user == null) {
          throw new EmailChangeTokenInvalidError();
        }

        const token = await trx('email_change_tokens')
          .where({ id: params.tokenId })
          .forUpdate()
          .first();
        if (
          token == null ||
          token.consumed_at != null ||
          new Date(token.expires_at).getTime() < now.getTime()
        ) {
          throw new EmailChangeTokenInvalidError();
        }

        const collision = await trx(this.table)
          .whereRaw('LOWER(TRIM(email)) = ?', [nextEmail])
          .whereNot({ id: params.userId })
          .first();
        if (collision != null) {
          throw new EmailAlreadyInUseError();
        }

        const oldEmail = String(user.email).trim().toLowerCase();
        // A plan paid from the new address belongs to someone, and the link
        // that confirms this change is one click in that person's mailbox. A
        // row linked to this account proves nothing here: editing a Stripe
        // customer's email can plant one.
        if (await addressCarriesPlan(trx, nextEmail)) {
          throw new EmailAlreadyInUseError();
        }
        // Read before the address moves: afterwards no account sits on it, and
        // an address with no account reads as proven. Confirming the new
        // address says nothing about the old one, so an unproven account
        // leaves its plan and any customer a webhook stamped on it behind.
        const ownsPlan = await payerAddressIsProven(trx, oldEmail);
        const keepsCustomer = await accountHoldsAddress(trx, oldEmail);
        await trx(this.table)
          .where({ id: params.userId })
          .update({
            email: nextEmail,
            ...CLEARED_RESET_TOKEN,
            ...(params.disposableEmail == null
              ? {}
              : { disposable_email: params.disposableEmail }),
            ...(keepsCustomer ? {} : { stripe_customer_id: null }),
          });
        await this.spendUnusedMagicTokensQuery(trx, [params.userId]);
        await (ownsPlan
          ? this.relinkSubscriptionsForEmailChangeQuery(
              trx,
              oldEmail,
              nextEmail
            )
          : this.relinkSubscriptionsOwnedByAccountQuery(
              trx,
              oldEmail,
              nextEmail
            ));
        await this.forgetPauseNoticesForAddressQuery(trx, oldEmail);
        await trx('email_change_tokens')
          .where({ user_id: params.userId })
          .whereNull('consumed_at')
          .update({ consumed_at: trx.fn.now() });
      });
    } catch (error) {
      if (error instanceof EmailAlreadyInUseError) {
        return { ok: false, reason: 'email_taken' };
      }
      if (error instanceof EmailChangeTokenInvalidError) {
        return { ok: false, reason: 'invalid_token' };
      }
      if ((error as { code?: string }).code === '23505') {
        return { ok: false, reason: 'email_taken' };
      }
      throw error;
    }
    return { ok: true };
  }

  async getSubscriptionLinkedEmail(owner: string) {
    const user = await this.database(this.table).where({ id: owner }).first();
    if (!user || !(await payerAddressIsProven(this.database, user.email))) {
      return null;
    }

    const subscription: Subscriptions = await this.database('subscriptions')
      .where({ email: user.email.toLowerCase() })
      .select('linked_email')
      .first();
    return subscription?.linked_email;
  }

  updateLastLoginAt(id: string) {
    return this.database(this.table).where({ id }).update({
      last_login_at: this.database.fn.now(),
    });
  }

  updateName(id: string | number, name: string) {
    return this.database(this.table).where({ id }).update({ name });
  }

  markAnkifyWelcomeSeen(id: string) {
    return this.database(this.table).where({ id }).update({
      ankify_welcome_seen: true,
    });
  }

  firstConfirmationQuery(queryable: Knex | Knex.Transaction, userId: string) {
    return queryable(this.table)
      .update({ email_verified: true })
      .where({ id: userId, email_verified: false });
  }

  private confirmFirstProof(
    userId: string,
    onFirstProof: (
      trx: Knex.Transaction,
      account: FirstProofAccount
    ) => Promise<boolean>
  ): Promise<boolean> {
    return this.database.transaction(async (trx) => {
      const flipped = await this.firstConfirmationQuery(trx, userId);
      if (flipped === 0) {
        return false;
      }
      const account: FirstProofAccount = await trx(this.table)
        .where({ id: userId })
        .first('id', 'email', 'password');
      return onFirstProof(trx, account);
    });
  }

  private async holdsPaidAccessBesideOwnAddressPlan(
    trx: Knex.Transaction,
    account: FirstProofAccount
  ): Promise<boolean> {
    if (await addressCarriesPlan(trx, account.email)) {
      return false;
    }
    const grants = await trx(this.table)
      .where({ id: account.id })
      .first('patreon', 'ankify_access');
    if (
      hasAnkifyAccess(
        {
          patreon: Boolean(grants?.patreon),
          ankify_access: Boolean(grants?.ankify_access),
        },
        PLANS_READ_BY_ADDRESS,
        ''
      )
    ) {
      return true;
    }
    if (await addressHasLinkedPlan(trx, account.email)) {
      return true;
    }
    const livePass = await new UserPassRepository(trx).findActive(
      Number(account.id),
      new Date()
    );
    return livePass != null;
  }

  private retirePassword(trx: Knex.Transaction, account: FirstProofAccount) {
    return trx(this.table)
      .where({ id: account.id })
      .update({ password: retiredPassword(account.password) });
  }

  resetPasswordEndingAccess(
    hashPassword: string,
    resetToken: string
  ): Promise<number> {
    const resetTokenHash = hmacToken(resetToken);
    return this.database.transaction(async (trx) => {
      const owner = await trx(this.table)
        .where({ reset_token: resetTokenHash })
        .forUpdate()
        .first('id');
      if (owner?.id == null) {
        return 0;
      }
      const updated = await this.redeemResetTokenQuery(
        trx,
        hashPassword,
        resetTokenHash
      );
      if (updated === 0) {
        return 0;
      }
      await this.endAccessOf(trx, String(owner.id));
      return updated;
    });
  }

  endEveryAccessOf(userId: string): Promise<void> {
    return this.database.transaction(async (trx) => {
      await this.endAccessOf(trx, userId);
      await trx(this.table).where({ id: userId }).update(CLEARED_RESET_TOKEN);
    });
  }

  private async endAccessOf(
    trx: Knex.Transaction,
    userId: string
  ): Promise<void> {
    await trx(this.table).where({ id: userId }).forUpdate().first('id');
    const now = trx.fn.now();
    await trx('access_tokens').where({ owner: userId }).del();
    await this.spendUnusedMagicTokensQuery(trx, [Number(userId)]);
    await trx('mcp_access_tokens')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
    await trx('mcp_refresh_tokens')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
    await trx('mcp_authorization_codes')
      .where({ user_id: userId })
      .whereNull('consumed_at')
      .update({ consumed_at: now });
    await trx('email_change_tokens')
      .where({ user_id: userId })
      .whereNull('consumed_at')
      .update({ consumed_at: now });
    await trx('ankify_session_tokens')
      .where({ owner: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
    await trx('api_keys')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: now });
  }

  markEmailVerifiedEndingEarlierAccess(userId: string): Promise<boolean> {
    return this.confirmFirstProof(userId, async (trx, account) => {
      await this.retirePassword(trx, account);
      await this.endAccessOf(trx, userId);
      return true;
    });
  }

  markEmailVerifiedKeepingPaidAccess(userId: string): Promise<boolean> {
    return this.confirmFirstProof(userId, async (trx, account) => {
      if (await this.holdsPaidAccessBesideOwnAddressPlan(trx, account)) {
        return false;
      }
      await this.retirePassword(trx, account);
      await this.endAccessOf(trx, userId);
      return true;
    });
  }

  // A paid account stays unconfirmed so the new password confirms it, which
  // ends its earlier access then.
  markEmailVerifiedBeforeReset(userId: string): Promise<boolean> {
    return this.confirmFirstProof(userId, async (trx, account) => {
      if (await this.holdsPaidAccessBesideOwnAddressPlan(trx, account)) {
        await trx(this.table)
          .where({ id: userId })
          .update({ email_verified: false });
        return false;
      }
      await this.retirePassword(trx, account);
      await this.endAccessOf(trx, userId);
      return true;
    });
  }

  markEmailVerifiedAfterReset(userId: string): Promise<boolean> {
    return this.confirmFirstProof(userId, async (trx) => {
      await this.endAccessOf(trx, userId);
      return true;
    });
  }

  currentPasswordQuery(userId: string) {
    return this.database(this.table)
      .where({ id: userId })
      .forShare()
      .first('password');
  }

  async currentPasswordOf(userId: string): Promise<string | undefined> {
    const row = await this.currentPasswordQuery(userId);
    return row?.password;
  }

  updatePatreonByEmail(email: string, patreon: boolean): Promise<number> {
    return this.database(this.table)
      .whereRaw('TRIM(LOWER(email)) = ?', [email.toLowerCase().trim()])
      .update({ patreon });
  }

  grantLifetimeByEmailUnlessRefunded(email: string, paymentIntentId: string) {
    return this.database(this.table)
      .whereRaw('TRIM(LOWER(email)) = ?', [email.toLowerCase().trim()])
      .whereNotExists((refunded) => {
        refunded
          .select(1)
          .from(REFUNDED_PAYMENT_INTENTS_TABLE)
          .where('payment_intent_id', paymentIntentId);
      })
      .update({ patreon: true });
  }

  async findAccountsByEmailOrStripeCustomer(
    email: string,
    customerId: string
  ): Promise<LifetimePayerAccount[]> {
    const rows: {
      id: number | string;
      email: string | null;
      stripe_customer_id: string | null;
      patreon: boolean | number | null;
    }[] = await this.database(this.table)
      .whereRaw('TRIM(LOWER(email)) = ?', [email.toLowerCase().trim()])
      .orWhere('stripe_customer_id', customerId)
      .select('id', 'email', 'stripe_customer_id', 'patreon');
    return rows.map((row) => ({
      id: Number(row.id),
      email: row.email,
      stripeCustomerId: row.stripe_customer_id,
      patreon: Boolean(row.patreon),
    }));
  }

  endLifetimeById(id: number): Promise<number> {
    return this.database(this.table)
      .where({ id })
      .where('patreon', true)
      .update({ patreon: false });
  }

  async hasLifetimeForPayer(
    email: string | null,
    customerId: string | null
  ): Promise<boolean> {
    if (email == null && customerId == null) {
      return false;
    }
    const row = await this.database(this.table)
      .where('patreon', true)
      .where((payer) => {
        if (email != null) {
          payer.orWhereRaw('TRIM(LOWER(email)) = ?', [
            email.toLowerCase().trim(),
          ]);
        }
        if (customerId != null) {
          payer.orWhere('stripe_customer_id', customerId);
        }
      })
      .first('id');
    return row != null;
  }

  async getCardUsage(id: string | number): Promise<{
    cards_used: number;
    month_started_at: Date | null;
    disposable_email: boolean;
  }> {
    const row = await this.database
      .table(this.table)
      .where({ id })
      .first(
        'cards_used_this_month',
        'cards_month_started_at',
        'disposable_email'
      );
    if (!row) {
      return { cards_used: 0, month_started_at: null, disposable_email: false };
    }
    const disposable_email = Boolean(row.disposable_email);
    const startedAt = toDateOrNull(row.cards_month_started_at ?? null);
    if (startedAt && isNewMonth(startedAt, new Date())) {
      const monthStart = startOfMonthUtc(new Date());
      await this.database(this.table)
        .where({ id })
        .where('cards_month_started_at', '<', monthStart)
        .update({
          cards_used_this_month: 0,
          cards_month_started_at: monthStart,
        });
      return { cards_used: 0, month_started_at: monthStart, disposable_email };
    }
    return {
      cards_used: row.cards_used_this_month ?? 0,
      month_started_at: startedAt,
      disposable_email,
    };
  }

  setSignupCountryIfMissing(id: string | number, country: string) {
    return this.database(this.table)
      .where({ id })
      .whereNull('signup_country')
      .update({ signup_country: country });
  }

  setChatConsentAt(userId: number): Promise<void> {
    return this.database(this.table)
      .where({ id: userId })
      .update({ chat_consent_at: this.database.fn.now() })
      .then(() => undefined);
  }

  getSignupCountry(id: string | number): Promise<string | null> {
    return this.database(this.table)
      .where({ id })
      .select('signup_country')
      .first()
      .then(
        (row: { signup_country: string | null } | undefined) =>
          row?.signup_country ?? null
      );
  }

  signupCountryBreakdown(sinceDays: number) {
    return this.database(this.table)
      .whereNotNull('signup_country')
      .where(
        'created_at',
        '>=',
        this.database.raw("NOW() - (? * INTERVAL '1 day')", [sinceDays])
      )
      .select('signup_country')
      .count<{ signup_country: string; count: string }[]>('* as count')
      .groupBy('signup_country')
      .orderBy('count', 'desc');
  }

  async countBySignupCountry(
    since: Date,
    limit: number
  ): Promise<{ country: string; count: number }[]> {
    const rows = (await this.database(this.table)
      .whereNotNull('signup_country')
      .where('created_at', '>=', since)
      .select('signup_country')
      .count<{ signup_country: string; count: string }[]>('* as count')
      .groupBy('signup_country')
      .orderBy('count', 'desc')
      .limit(limit)) as { signup_country: string; count: string }[];
    return rows.map((row) => ({
      country: row.signup_country,
      count: Number(row.count),
    }));
  }

  async getSignupOriginsByIds(
    userIds: number[]
  ): Promise<Map<number, string | null>> {
    if (userIds.length === 0) return new Map();
    const rows = (await this.database(this.table)
      .whereIn('id', userIds)
      .whereNotNull('signup_origin')
      .select('id', 'signup_origin')) as {
      id: number;
      signup_origin: string;
    }[];
    return new Map(rows.map((row) => [Number(row.id), row.signup_origin]));
  }

  markOnboarded(id: string | number) {
    return this.database(this.table)
      .where({ id })
      .whereNull('onboarded_at')
      .update({ onboarded_at: this.database.fn.now() });
  }

  incrementCardUsage(id: string | number, cardCount: number) {
    if (cardCount <= 0) return Promise.resolve(0);
    const monthStart = startOfMonthUtc(new Date());
    return this.database(this.table)
      .where({ id })
      .update({
        cards_used_this_month: this.database.raw(
          `CASE WHEN cards_month_started_at < ? THEN ? ELSE cards_used_this_month + ? END`,
          [monthStart, cardCount, cardCount]
        ),
        cards_month_started_at: this.database.raw(
          `CASE WHEN cards_month_started_at < ? THEN ? ELSE cards_month_started_at END`,
          [monthStart, monthStart]
        ),
      });
  }

  cardUsageWithinLimitUpdate(
    id: string | number,
    cardCount: number,
    limit: number
  ) {
    const monthStart = startOfMonthUtc(new Date());
    return this.database(this.table)
      .where({ id })
      .whereRaw(
        `(CASE WHEN cards_month_started_at < ? THEN 0 ELSE cards_used_this_month END) + ? <= ?`,
        [monthStart, cardCount, limit]
      )
      .update({
        cards_used_this_month: this.database.raw(
          `CASE WHEN cards_month_started_at < ? THEN ? ELSE cards_used_this_month + ? END`,
          [monthStart, cardCount, cardCount]
        ),
        cards_month_started_at: this.database.raw(
          `CASE WHEN cards_month_started_at < ? THEN ? ELSE cards_month_started_at END`,
          [monthStart, monthStart]
        ),
      });
  }

  giveBackCardUsage(id: string | number, cardCount: number) {
    const monthStart = startOfMonthUtc(new Date());
    return this.database(this.table)
      .where({ id })
      .where((current) =>
        current
          .whereNull('cards_month_started_at')
          .orWhere('cards_month_started_at', '>=', monthStart)
      )
      .update({
        cards_used_this_month: this.database.raw(
          `CASE WHEN cards_used_this_month > ? THEN cards_used_this_month - ? ELSE 0 END`,
          [cardCount, cardCount]
        ),
      });
  }

  async addCardUsageWithinLimit(
    id: string | number,
    cardCount: number,
    limit: number
  ): Promise<boolean> {
    if (cardCount <= 0) return true;
    const updated = await this.cardUsageWithinLimitUpdate(id, cardCount, limit);
    return updated === 1;
  }

  async getPrintUsage(
    id: string | number
  ): Promise<{ prints_used: number; month_started_at: Date | null }> {
    const row = await this.database
      .table(this.table)
      .where({ id })
      .select('pdf_prints_this_month', 'prints_month_started_at')
      .first();
    if (!row) {
      return { prints_used: 0, month_started_at: null };
    }
    const startedAt: Date | null = row.prints_month_started_at ?? null;
    if (startedAt && isNewMonth(startedAt, new Date())) {
      return { prints_used: 0, month_started_at: startedAt };
    }
    return {
      prints_used: row.pdf_prints_this_month ?? 0,
      month_started_at: startedAt,
    };
  }

  incrementPrintUsage(id: string | number) {
    const monthStart = startOfMonthUtc(new Date());
    return this.database(this.table)
      .where({ id })
      .update({
        pdf_prints_this_month: this.database.raw(
          `CASE WHEN prints_month_started_at < ? THEN 1 ELSE pdf_prints_this_month + 1 END`,
          [monthStart]
        ),
        prints_month_started_at: this.database.raw(
          `CASE WHEN prints_month_started_at < ? THEN ? ELSE prints_month_started_at END`,
          [monthStart, monthStart]
        ),
      });
  }

  setStripeCustomerId(
    id: string | number,
    stripeCustomerId: string,
    trx?: Knex.Transaction
  ) {
    const db = trx ?? this.database;
    return db(this.table)
      .where({ id })
      .update({ stripe_customer_id: stripeCustomerId });
  }

  getStripeCustomerId(id: string | number): Promise<string | null> {
    return this.database(this.table)
      .where({ id })
      .select('stripe_customer_id')
      .first()
      .then(
        (row: { stripe_customer_id: string | null } | undefined) =>
          row?.stripe_customer_id ?? null
      );
  }

  async claimStripeCustomerId(
    id: string | number,
    candidateId: string
  ): Promise<string> {
    await this.database(this.table)
      .where({ id })
      .whereNull('stripe_customer_id')
      .update({ stripe_customer_id: candidateId });
    const current = await this.getStripeCustomerId(id);
    return current ?? candidateId;
  }

  async clearStripeCustomerIdIf(
    id: string | number,
    oldValue: string
  ): Promise<void> {
    await this.database(this.table)
      .where({ id, stripe_customer_id: oldValue })
      .update({ stripe_customer_id: null });
  }

  async countTotalUsers(): Promise<number> {
    const row = (await this.database(this.table)
      .count<{ count: string | number }>('* as count')
      .first()) as { count: string | number } | undefined;
    return Number(row?.count ?? 0);
  }

  async countSignupsSince(since: Date): Promise<number> {
    const row = (await this.database(this.table)
      .where('created_at', '>=', since)
      .count<{ count: string | number }>('* as count')
      .first()) as { count: string | number } | undefined;
    return Number(row?.count ?? 0);
  }
}

export class InMemoryUserSignupCountsRepository implements IUserSignupCountsRepository {
  private totalUsers = 0;

  private readonly signupDates: Date[] = [];

  setTotalUsers(total: number): void {
    this.totalUsers = total;
  }

  addSignup(createdAt: Date): void {
    this.signupDates.push(createdAt);
  }

  async countTotalUsers(): Promise<number> {
    return this.totalUsers;
  }

  async countSignupsSince(since: Date): Promise<number> {
    return this.signupDates.filter((date) => date >= since).length;
  }
}

export default UsersRepository;
