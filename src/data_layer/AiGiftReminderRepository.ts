import type { Knex } from 'knex';

import type { AiGiftGrant } from '../lib/claude/aiCredits/gift/giftBalance';

export const AI_GIFT_REMINDER_CAMPAIGN = 'ai_gift_reminder';

const AI_USAGE_EVENT = 'ai_usage_recorded';

export interface AiGiftReminderCandidate {
  email: string;
  patreon: boolean;
  grant: AiGiftGrant;
  spendUsd: number;
}

export interface IAiGiftReminderRepository {
  findCandidates(now: Date): Promise<AiGiftReminderCandidate[]>;
  claimReminder(userId: number, token: string): Promise<boolean>;
  releaseReminder(userId: number, token: string): Promise<void>;
}

interface CandidateRow {
  gift_id: number | string;
  user_id: number | string;
  email: string;
  patreon: boolean | number | null;
  credits: number | string;
  claimed_at: Date | string;
  expires_at: Date | string;
  first_used_at: Date | string | null;
  spend_usd: number | string | null;
}

function toCandidate(row: CandidateRow): AiGiftReminderCandidate {
  return {
    email: row.email,
    patreon: row.patreon === true || row.patreon === 1,
    grant: {
      id: Number(row.gift_id),
      userId: Number(row.user_id),
      credits: Number(row.credits),
      claimedAt: new Date(row.claimed_at),
      expiresAt: new Date(row.expires_at),
      firstUsedAt:
        row.first_used_at == null ? null : new Date(row.first_used_at),
    },
    spendUsd: Number(row.spend_usd ?? 0),
  };
}

// Accounts holding a gift grant that is still running, with what the grant
// has cost so far, read from the same ai_usage_recorded rows the spend guard
// charges. Mirrors the pass ending audience: a deleted account has no users
// row to join, an opted out account is left out, and an account already sent
// this reminder has its row in pass_winback_notifications. Suppressed
// addresses are left out by the caller, the way the pass ending sender does.
export class AiGiftReminderRepository implements IAiGiftReminderRepository {
  private readonly notificationsTable = 'pass_winback_notifications';

  constructor(private readonly database: Knex) {}

  buildCandidatesQuery(now: Date): Knex.QueryBuilder {
    const db = this.database;
    const spend = db('events')
      .select(db.raw("coalesce(sum((events.props->>'cost_usd')::numeric), 0)"))
      .where('events.name', AI_USAGE_EVENT)
      .whereRaw('events.user_id = ai_credit_gifts.user_id')
      .whereRaw('events.created_at >= ai_credit_gifts.claimed_at')
      .whereRaw("events.props->>'gift_id' = ai_credit_gifts.id::text");
    return db('ai_credit_gifts')
      .join('users', 'users.id', 'ai_credit_gifts.user_id')
      .select(
        'ai_credit_gifts.id as gift_id',
        'ai_credit_gifts.user_id',
        'users.email',
        'users.patreon',
        'ai_credit_gifts.credits',
        'ai_credit_gifts.claimed_at',
        'ai_credit_gifts.expires_at',
        'ai_credit_gifts.first_used_at',
        spend.as('spend_usd')
      )
      .where('ai_credit_gifts.claimed_at', '<=', now)
      .where('ai_credit_gifts.expires_at', '>', now)
      .whereNotExists(
        db('email_preferences')
          .whereRaw('email_preferences.user_id = users.id')
          .where('email_preferences.marketing_opt_out', true)
          .limit(1)
      )
      .whereNotExists(
        db(this.notificationsTable)
          .whereRaw(`${this.notificationsTable}.user_id = users.id`)
          .where(
            `${this.notificationsTable}.campaign`,
            AI_GIFT_REMINDER_CAMPAIGN
          )
          .limit(1)
      )
      .orderBy('ai_credit_gifts.id', 'asc');
  }

  async findCandidates(now: Date): Promise<AiGiftReminderCandidate[]> {
    const rows = (await this.buildCandidatesQuery(now)) as CandidateRow[];
    return rows.map(toCandidate);
  }

  async claimReminder(userId: number, token: string): Promise<boolean> {
    const rows = await this.database(this.notificationsTable)
      .insert({ user_id: userId, campaign: AI_GIFT_REMINDER_CAMPAIGN, token })
      .onConflict(['user_id', 'campaign'])
      .ignore()
      .returning('id');
    return rows.length > 0;
  }

  async releaseReminder(userId: number, token: string): Promise<void> {
    await this.database(this.notificationsTable)
      .where({ user_id: userId, campaign: AI_GIFT_REMINDER_CAMPAIGN, token })
      .del();
  }
}

export interface InMemoryReminderAccount {
  email: string;
  patreon?: boolean;
  grant: AiGiftGrant;
  spendUsd: number;
  optedOut?: boolean;
  deleted?: boolean;
}

// A stand-in with the same rules as the SQL above, for use case tests.
export class InMemoryAiGiftReminderRepository implements IAiGiftReminderRepository {
  readonly accounts: InMemoryReminderAccount[] = [];
  readonly claims: Array<{ userId: number; token: string }> = [];

  async findCandidates(now: Date): Promise<AiGiftReminderCandidate[]> {
    return this.accounts
      .filter(
        (account) =>
          account.deleted !== true &&
          account.optedOut !== true &&
          account.grant.claimedAt.getTime() <= now.getTime() &&
          account.grant.expiresAt.getTime() > now.getTime() &&
          !this.claims.some((claim) => claim.userId === account.grant.userId)
      )
      .map((account) => ({
        email: account.email,
        patreon: account.patreon === true,
        grant: { ...account.grant },
        spendUsd: account.spendUsd,
      }));
  }

  async claimReminder(userId: number, token: string): Promise<boolean> {
    if (this.claims.some((claim) => claim.userId === userId)) {
      return false;
    }
    this.claims.push({ userId, token });
    return true;
  }

  async releaseReminder(userId: number, token: string): Promise<void> {
    const index = this.claims.findIndex(
      (claim) => claim.userId === userId && claim.token === token
    );
    if (index !== -1) {
      this.claims.splice(index, 1);
    }
  }
}

export default AiGiftReminderRepository;
