import type { Knex } from 'knex';

import {
  HARD_SUPPRESSION_EVENT_TYPES,
  type ISuppressionEventsRepository,
} from './SuppressionEventsRepository';
import { emailHash } from '../lib/emailHash';

export const INACTIVITY_DELETION_GRACE_DAYS = 14;

// The warning names the UTC day 14 days after sent_at. That day ends at
// 15 days after sent_at's UTC midnight, plus 12 hours for UTC-12, so waiting
// 15 days 12 hours from sent_at itself never deletes before it has ended
// anywhere.
const DELETION_WAITS_PAST_NAMED_DAY = '15 days 12 hours';

export const INACTIVITY_WINDOW = '6 months';

const RECENT_ACTIVITY_CUTOFF = `now() - interval '${INACTIVITY_WINDOW}'`;

// A warning sent before MCP use counted as activity, or one left in the
// backlog the daily deletion cap builds up, may predate activity in the
// window, so deletion spares activity since whichever came first.
const ACTIVITY_SINCE_WARNING = `LEAST(ie.sent_at, ${RECENT_ACTIVITY_CUTOFF})`;

// Matches emailHash() in lib/emailHash.ts and isSuppressed(): the newest event
// for the address decides.
const latestSuppressionEventFor = (emailColumn: string) =>
  `(select se.event_type from suppression_events as se where se.email_hash = encode(sha256(convert_to(lower(trim(${emailColumn})), 'UTF8')), 'hex') order by se.event_at desc limit 1)`;

const HARD_TYPE_PLACEHOLDERS = HARD_SUPPRESSION_EVENT_TYPES.map(() => '?').join(
  ', '
);

export interface IInactivityEmailRepository {
  getUsersToNotify(
    limit?: number
  ): Promise<Array<{ id: number; name: string; email: string }>>;
  getUsersToDelete(
    limit?: number
  ): Promise<Array<{ id: number; email: string }>>;
  getDeadAddressCandidates(
    limit?: number
  ): Promise<Array<{ id: number; email: string }>>;
  recordSend(userId: number, token: string): Promise<Date>;
  releaseSend(token: string): Promise<void>;
  findByToken(token: string): Promise<{ id: number; userId: number } | null>;
}

interface UserRow {
  id: number;
  name: string;
  email: string;
}

interface InactivityEmailRow {
  id: number;
  user_id: number;
}

export class InactivityEmailRepository implements IInactivityEmailRepository {
  private readonly table = 'inactivity_emails';

  constructor(private readonly database: Knex) {}

  buildUsersToNotifyQuery(limit: number) {
    return this.database<UserRow>('users')
      .select('users.id', 'users.name', 'users.email')
      .where(function () {
        this.whereRaw(
          `users.last_login_at < now() - interval '${INACTIVITY_WINDOW}'`
        ).orWhereRaw(
          `users.last_login_at IS NULL AND users.created_at < now() - interval '${INACTIVITY_WINDOW}'`
        );
      })
      .modify<UserRow, UserRow[]>(this.excludeEverPaid('users'))
      .modify<UserRow, UserRow[]>(
        this.excludeActivitySince('users.id', RECENT_ACTIVITY_CUTOFF)
      )
      .whereNotExists(
        this.database(this.table)
          .whereRaw('inactivity_emails.user_id = users.id')
          .limit(1)
      )
      .whereRaw(
        `coalesce(${latestSuppressionEventFor('users.email')}, '') not in (${HARD_TYPE_PLACEHOLDERS})`,
        [...HARD_SUPPRESSION_EVENT_TYPES]
      )
      .limit(limit);
  }

  async getUsersToNotify(
    limit = 500
  ): Promise<Array<{ id: number; name: string; email: string }>> {
    const rows = await this.buildUsersToNotifyQuery(limit);

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
    }));
  }

  buildUsersToDeleteQuery(limit: number) {
    return this.database<UserRow>(`${this.table} as ie`)
      .join('users as u', 'u.id', 'ie.user_id')
      .select('u.id', 'u.email')
      .whereRaw(
        `ie.sent_at < now() - interval '${DELETION_WAITS_PAST_NAMED_DAY}'`
      )
      .where(function () {
        this.whereNull('u.last_login_at').orWhereRaw(
          'u.last_login_at < ie.sent_at'
        );
      })
      .modify<UserRow, UserRow[]>(this.excludeEverPaid('u'))
      .modify<UserRow, UserRow[]>(
        this.excludeActivitySince('u.id', ACTIVITY_SINCE_WARNING)
      )
      .orderBy('ie.sent_at', 'asc')
      .limit(limit);
  }

  async getUsersToDelete(
    limit = 100
  ): Promise<Array<{ id: number; email: string }>> {
    const rows = await this.buildUsersToDeleteQuery(limit);

    return rows.map((row) => ({ id: row.id, email: row.email }));
  }

  buildDeadAddressCandidatesQuery(limit: number) {
    return this.database<UserRow>('users as u')
      .select('u.id', 'u.email')
      .where(function () {
        this.whereRaw(
          `u.last_login_at < now() - interval '${INACTIVITY_WINDOW}'`
        ).orWhereRaw(
          `u.last_login_at IS NULL AND u.created_at < now() - interval '${INACTIVITY_WINDOW}'`
        );
      })
      .modify<UserRow, UserRow[]>(this.excludeEverPaid('u'))
      .modify<UserRow, UserRow[]>(
        this.excludeActivitySince('u.id', RECENT_ACTIVITY_CUTOFF)
      )
      .whereRaw(
        `${latestSuppressionEventFor('u.email')} in (${HARD_TYPE_PLACEHOLDERS})`,
        [...HARD_SUPPRESSION_EVENT_TYPES]
      )
      .orderBy('u.id', 'asc')
      .limit(limit);
  }

  // The job never warns or deletes anyone who has ever paid: a lapsed or
  // cancelled plan, an expired pass, a spent credit pack and an Apple purchase
  // all spare the account, as does a payment on an address it may hold. Each
  // match is its own NOT EXISTS, without an OR, so Postgres can run it as a
  // hashed anti-join instead of rescanning the table per user. Every predicate
  // here only spares a user, so a loose match costs nothing.
  private excludeEverPaid(user: string) {
    const database = this.database;
    const address = `lower(trim(${user}.email))`;
    const paidRowFor = (table: string, correlation: string) =>
      database(table).whereRaw(correlation).limit(1);
    return (query: Knex.QueryBuilder) => {
      query
        .whereRaw(`${user}.patreon IS NOT TRUE`)
        .whereRaw(`${user}.ankify_access IS NOT TRUE`)
        .whereRaw(`${user}.stripe_customer_id IS NULL`)
        .whereNotExists(
          paidRowFor(
            'subscriptions',
            `lower(trim(subscriptions.email)) = ${address}`
          )
        )
        .whereNotExists(
          paidRowFor(
            'subscriptions',
            `lower(trim(subscriptions.linked_email)) = ${address}`
          )
        )
        .whereNotExists(
          paidRowFor(
            'subscriptions',
            `subscriptions.payload->'metadata'->>'user_id' = ${user}.id::text`
          )
        )
        .whereNotExists(
          paidRowFor(
            'subscriptions_developer',
            `subscriptions_developer.user_id = ${user}.id`
          )
        )
        .whereNotExists(
          paidRowFor(
            'subscriptions_developer',
            `lower(trim(subscriptions_developer.email)) = ${address}`
          )
        )
        .whereNotExists(
          paidRowFor('user_passes', `user_passes.user_id = ${user}.id`)
        )
        .whereNotExists(
          paidRowFor(
            'anonymous_passes',
            `anonymous_passes.claimed_by_user_id = ${user}.id`
          )
        )
        .whereNotExists(
          paidRowFor(
            'anonymous_passes',
            `anonymous_passes.buyer_email_hash = encode(sha256(convert_to(${address}, 'UTF8')), 'hex')`
          )
        )
        .whereNotExists(
          paidRowFor(
            'day_pass_credits',
            `day_pass_credits.user_id = ${user}.id`
          )
        )
        .whereNotExists(
          paidRowFor(
            'ai_credit_grants',
            `ai_credit_grants.user_id = ${user}.id`
          )
        )
        .whereNotExists(
          paidRowFor(
            'apple_transactions',
            `apple_transactions.user_id = ${user}.id`
          )
        );
    };
  }

  // last_login_at only moves on a web sign-in, so someone who only uses 2anki
  // through the MCP connector looks inactive by it. A saved deck, a connector
  // authorization or a tool call counts too. Free uploads are swept daily and
  // refresh tokens are reaped 30 days after they expire, so the
  // mcp_tool_called event is the record that lasts the whole window.
  private excludeActivitySince(userId: string, since: string) {
    const database = this.database;
    return (query: Knex.QueryBuilder) => {
      query
        .whereNotExists(
          database('uploads')
            .whereRaw(`uploads.owner = ${userId}`)
            .whereRaw(`uploads.created_at > ${since}`)
            .limit(1)
        )
        .whereNotExists(
          database('mcp_refresh_tokens')
            .whereRaw(`mcp_refresh_tokens.user_id = ${userId}`)
            .whereRaw(`mcp_refresh_tokens.created_at > ${since}`)
            .limit(1)
        )
        .whereNotExists(
          database('events')
            .where('events.name', 'mcp_tool_called')
            .whereRaw(`events.user_id = ${userId}`)
            .whereRaw(`events.created_at > ${since}`)
            .limit(1)
        );
    };
  }

  async getDeadAddressCandidates(
    limit = 100
  ): Promise<Array<{ id: number; email: string }>> {
    const rows = await this.buildDeadAddressCandidatesQuery(limit);
    return rows.map((row) => ({ id: row.id, email: row.email }));
  }

  buildRecordSendQuery(userId: number, token: string) {
    return this.database(this.table)
      .insert({ user_id: userId, token })
      .returning<Array<{ sent_at: Date }>>('sent_at');
  }

  async recordSend(userId: number, token: string): Promise<Date> {
    const [row] = await this.buildRecordSendQuery(userId, token);
    return row.sent_at;
  }

  buildReleaseSendQuery(token: string) {
    return this.database(this.table).where('token', token).delete();
  }

  async releaseSend(token: string): Promise<void> {
    await this.buildReleaseSendQuery(token);
  }

  async findByToken(
    token: string
  ): Promise<{ id: number; userId: number } | null> {
    const row = await this.database<InactivityEmailRow>(this.table)
      .select('id', 'user_id')
      .where('token', token)
      .first();
    if (row == null) {
      return null;
    }
    return { id: row.id, userId: row.user_id };
  }
}

export class InMemoryInactivityEmailRepository implements IInactivityEmailRepository {
  private usersToReturn: Array<{ id: number; name: string; email: string }> =
    [];
  private usersToDelete: Array<{ id: number; email: string }> = [];
  private deadAddressCandidates: Array<{ id: number; email: string }> = [];
  private readonly sentUserIds = new Set<number>();
  private emails: Array<{ id: number; userId: number; token: string }> = [];
  private nextId = 1;

  constructor(private readonly suppressions?: ISuppressionEventsRepository) {}

  private async keepBySuppression<T extends { email: string }>(
    users: T[],
    wantSuppressed: boolean
  ): Promise<T[]> {
    const suppressions = this.suppressions;
    if (suppressions == null) {
      return users;
    }
    const flags = await Promise.all(
      users.map((u) => suppressions.isSuppressed(emailHash(u.email)))
    );
    return users.filter((_, index) => flags[index] === wantSuppressed);
  }

  seedUsers(users: Array<{ id: number; name: string; email: string }>): void {
    this.usersToReturn = users;
  }

  seedUsersToDelete(users: Array<{ id: number; email: string }>): void {
    this.usersToDelete = users;
  }

  seedDeadAddressCandidates(users: Array<{ id: number; email: string }>): void {
    this.deadAddressCandidates = users;
  }

  async getUsersToNotify(
    limit = 500
  ): Promise<Array<{ id: number; name: string; email: string }>> {
    const unsent = this.usersToReturn.filter(
      (u) => !this.sentUserIds.has(u.id)
    );
    return (await this.keepBySuppression(unsent, false)).slice(0, limit);
  }

  async getUsersToDelete(
    limit = 100
  ): Promise<Array<{ id: number; email: string }>> {
    return this.usersToDelete.slice(0, limit);
  }

  async getDeadAddressCandidates(
    limit = 100
  ): Promise<Array<{ id: number; email: string }>> {
    return (
      await this.keepBySuppression(this.deadAddressCandidates, true)
    ).slice(0, limit);
  }

  async recordSend(userId: number, token: string): Promise<Date> {
    const id = this.nextId++;
    this.emails.push({ id, userId, token });
    this.sentUserIds.add(userId);
    return new Date();
  }

  async releaseSend(token: string): Promise<void> {
    const released = this.emails.find((e) => e.token === token);
    this.emails = this.emails.filter((e) => e.token !== token);
    if (released != null) {
      this.sentUserIds.delete(released.userId);
    }
  }

  async findByToken(
    token: string
  ): Promise<{ id: number; userId: number } | null> {
    const found = this.emails.find((e) => e.token === token);
    if (found == null) {
      return null;
    }
    return { id: found.id, userId: found.userId };
  }

  getSentUserIds(): ReadonlySet<number> {
    return this.sentUserIds;
  }

  clear(): void {
    this.usersToReturn = [];
    this.usersToDelete = [];
    this.deadAddressCandidates = [];
    this.sentUserIds.clear();
    this.emails = [];
    this.nextId = 1;
  }
}

export default InactivityEmailRepository;
