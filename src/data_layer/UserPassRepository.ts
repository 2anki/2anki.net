import type { Knex } from 'knex';
import { ActivePassRow } from '../lib/claude/aiCredits/allowance';
import { ADVISORY_LOCK_NAMESPACES } from './JobLockRepository';
import { refundAwareExpiry } from './RefundedPaymentIntentsRepository';

export type PassKind = '24h' | '7d' | '120d' | 'unlimited';

export interface UserPass {
  id: number;
  user_id: number;
  kind: PassKind;
  expires_at: Date;
  stripe_payment_intent_id: string;
}

export interface UserPassWindowRow {
  id: number;
  userId: number;
  kind: string;
  expiresAt: Date;
}

export interface IUserPassRepository {
  findActive(userId: number, now: Date): Promise<UserPass | null>;
  findActivePasses(userId: number, now: Date): Promise<ActivePassRow[]>;
  upsertWithExtension(
    userId: number,
    kind: PassKind,
    durationMs: number,
    stripePaymentIntentId: string,
    now: Date
  ): Promise<UserPass>;
  upsertWithAbsoluteExpiry(
    userId: number,
    kind: PassKind,
    expiresAt: Date,
    stripePaymentIntentId: string,
    trx?: Knex.Transaction
  ): Promise<UserPass>;
}

interface UserPassRow {
  id: number;
  user_id: number;
  kind: string;
  expires_at: Date;
  stripe_payment_intent_id: string;
}

function toUserPass(row: UserPassRow): UserPass {
  return {
    id: row.id,
    user_id: row.user_id,
    kind: row.kind as PassKind,
    expires_at:
      row.expires_at instanceof Date
        ? row.expires_at
        : new Date(row.expires_at),
    stripe_payment_intent_id: row.stripe_payment_intent_id,
  };
}

export class UserPassRepository implements IUserPassRepository {
  private readonly table = 'user_passes';

  constructor(private readonly database: Knex) {}

  async findActive(userId: number, now: Date): Promise<UserPass | null> {
    const row = await this.database<UserPassRow>(this.table)
      .where('user_id', userId)
      .where('expires_at', '>', now)
      .orderBy('expires_at', 'desc')
      .first();
    return row ? toUserPass(row) : null;
  }

  async findActivePasses(userId: number, now: Date): Promise<ActivePassRow[]> {
    const rows = await this.database<UserPassRow>(this.table)
      .where('user_id', userId)
      .where('expires_at', '>', now)
      .select('kind', 'expires_at');
    return rows.map((row) => ({
      kind: row.kind,
      expiresAt:
        row.expires_at instanceof Date
          ? row.expires_at
          : new Date(row.expires_at),
    }));
  }

  async existsByPaymentIntentId(paymentIntentId: string): Promise<boolean> {
    const row = await this.database<UserPassRow>(this.table)
      .where('stripe_payment_intent_id', paymentIntentId)
      .first();
    return row != null;
  }

  async findByPaymentIntentId(
    paymentIntentId: string
  ): Promise<UserPass | null> {
    const row = await this.database<UserPassRow>(this.table)
      .where('stripe_payment_intent_id', paymentIntentId)
      .first();
    return row ? toUserPass(row) : null;
  }

  buildEndByPaymentIntentIdQuery(paymentIntentId: string, now: Date) {
    return this.database<UserPassRow>(this.table)
      .where('stripe_payment_intent_id', paymentIntentId)
      .where('expires_at', '>', now)
      .update({ expires_at: now })
      .returning('*');
  }

  // Moves expires_at back to `now` for the pass bought with this payment
  // intent, if it is still running. Already-ended passes are left untouched,
  // so a redelivered webhook changes nothing and returns no rows.
  async endByPaymentIntentId(
    paymentIntentId: string,
    now: Date
  ): Promise<UserPass[]> {
    const rows: UserPassRow[] = await this.buildEndByPaymentIntentIdQuery(
      paymentIntentId,
      now
    );
    return rows.map(toUserPass);
  }

  async listActiveInWindow(
    since: Date,
    until: Date
  ): Promise<UserPassWindowRow[]> {
    const rows = await this.database<UserPassRow>(this.table)
      .select('id', 'user_id', 'kind', 'expires_at')
      .where('expires_at', '>=', since)
      .where('expires_at', '<=', until);
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      kind: row.kind,
      expiresAt:
        row.expires_at instanceof Date
          ? row.expires_at
          : new Date(row.expires_at),
    }));
  }

  async upsertWithExtension(
    userId: number,
    kind: PassKind,
    durationMs: number,
    stripePaymentIntentId: string,
    now: Date
  ): Promise<UserPass> {
    try {
      return await this.database.transaction((trx) =>
        this.extendLatestPassWhileLocked(
          trx,
          userId,
          kind,
          durationMs,
          stripePaymentIntentId,
          now
        )
      );
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr.code === '23505') {
        const idempotent = await this.findByPaymentIntentId(
          stripePaymentIntentId
        );
        if (idempotent) return idempotent;
      }
      throw err;
    }
  }

  private async extendLatestPassWhileLocked(
    trx: Knex.Transaction,
    userId: number,
    kind: PassKind,
    durationMs: number,
    stripePaymentIntentId: string,
    now: Date
  ): Promise<UserPass> {
    await trx.raw('select pg_advisory_xact_lock(?, ?)', [
      ADVISORY_LOCK_NAMESPACES.userPassGrants,
      userId,
    ]);

    const existing = await trx<UserPassRow>(this.table)
      .where('stripe_payment_intent_id', stripePaymentIntentId)
      .first();
    if (existing) {
      return toUserPass(existing);
    }

    const currentActive = await trx<UserPassRow>(this.table)
      .where('user_id', userId)
      .where('expires_at', '>', now)
      .orderBy('expires_at', 'desc')
      .first();

    const base = currentActive ? currentActive.expires_at : now;
    const baseMs =
      base instanceof Date ? base.getTime() : new Date(base).getTime();
    const expiresAt = new Date(baseMs + durationMs);

    const [row] = await trx<UserPassRow>(this.table)
      .insert({
        user_id: userId,
        kind,
        expires_at: refundAwareExpiry(
          trx,
          stripePaymentIntentId,
          expiresAt
        ) as unknown as Date,
        stripe_payment_intent_id: stripePaymentIntentId,
      })
      .returning('*');
    return toUserPass(row);
  }

  buildInsertWithAbsoluteExpiryQuery(
    userId: number,
    kind: PassKind,
    expiresAt: Date,
    stripePaymentIntentId: string,
    executor: Knex = this.database
  ) {
    return executor<UserPassRow>(this.table)
      .insert({
        user_id: userId,
        kind,
        expires_at: refundAwareExpiry(
          executor,
          stripePaymentIntentId,
          expiresAt
        ) as unknown as Date,
        stripe_payment_intent_id: stripePaymentIntentId,
      })
      .onConflict('stripe_payment_intent_id')
      .ignore()
      .returning('*');
  }

  async upsertWithAbsoluteExpiry(
    userId: number,
    kind: PassKind,
    expiresAt: Date,
    stripePaymentIntentId: string,
    trx?: Knex.Transaction
  ): Promise<UserPass> {
    const executor = trx ?? this.database;
    const [row]: UserPassRow[] = await this.buildInsertWithAbsoluteExpiryQuery(
      userId,
      kind,
      expiresAt,
      stripePaymentIntentId,
      executor
    );
    if (row != null) {
      return toUserPass(row);
    }
    const existing = await executor<UserPassRow>(this.table)
      .where('stripe_payment_intent_id', stripePaymentIntentId)
      .first();
    if (existing == null) {
      throw new Error('user pass insert conflicted but no row was found');
    }
    return toUserPass(existing);
  }
}

export class InMemoryUserPassRepository implements IUserPassRepository {
  private readonly rows: UserPass[] = [];
  private nextId = 1;

  // Payment intents already fully refunded; mirrors refunded_payment_intents
  // so an insert for one of them lands already ended, as in Postgres.
  constructor(
    private readonly refundedIntents: ReadonlySet<string> = new Set()
  ) {}

  private refundAware(
    paymentIntentId: string,
    expiresAt: Date,
    now: Date
  ): Date {
    if (!this.refundedIntents.has(paymentIntentId)) return expiresAt;
    return expiresAt < now ? expiresAt : now;
  }

  seed(row: Omit<UserPass, 'id'>): UserPass {
    const entry: UserPass = { id: this.nextId++, ...row };
    this.rows.push(entry);
    return entry;
  }

  async findActive(userId: number, now: Date): Promise<UserPass | null> {
    const active = this.rows
      .filter((r) => r.user_id === userId && r.expires_at > now)
      .sort((a, b) => b.expires_at.getTime() - a.expires_at.getTime());
    return active[0] ?? null;
  }

  async findActivePasses(userId: number, now: Date): Promise<ActivePassRow[]> {
    return this.rows
      .filter((r) => r.user_id === userId && r.expires_at > now)
      .map((r) => ({ kind: r.kind, expiresAt: r.expires_at }));
  }

  async existsByPaymentIntentId(paymentIntentId: string): Promise<boolean> {
    return this.rows.some(
      (r) => r.stripe_payment_intent_id === paymentIntentId
    );
  }

  async findByPaymentIntentId(
    paymentIntentId: string
  ): Promise<UserPass | null> {
    return (
      this.rows.find((r) => r.stripe_payment_intent_id === paymentIntentId) ??
      null
    );
  }

  async endByPaymentIntentId(
    paymentIntentId: string,
    now: Date
  ): Promise<UserPass[]> {
    const ended: UserPass[] = [];
    for (const row of this.rows) {
      if (
        row.stripe_payment_intent_id === paymentIntentId &&
        row.expires_at > now
      ) {
        row.expires_at = now;
        ended.push(row);
      }
    }
    return ended;
  }

  async upsertWithExtension(
    userId: number,
    kind: PassKind,
    durationMs: number,
    stripePaymentIntentId: string,
    now: Date
  ): Promise<UserPass> {
    const existing = this.rows.find(
      (r) => r.stripe_payment_intent_id === stripePaymentIntentId
    );
    if (existing) return existing;

    const currentActive = this.rows
      .filter((r) => r.user_id === userId && r.expires_at > now)
      .sort((a, b) => b.expires_at.getTime() - a.expires_at.getTime())[0];

    const base = currentActive ? currentActive.expires_at : now;
    const expiresAt = new Date(base.getTime() + durationMs);

    const entry: UserPass = {
      id: this.nextId++,
      user_id: userId,
      kind,
      expires_at: this.refundAware(stripePaymentIntentId, expiresAt, now),
      stripe_payment_intent_id: stripePaymentIntentId,
    };
    this.rows.push(entry);
    return entry;
  }

  async upsertWithAbsoluteExpiry(
    userId: number,
    kind: PassKind,
    expiresAt: Date,
    stripePaymentIntentId: string
  ): Promise<UserPass> {
    const existing = this.rows.find(
      (r) => r.stripe_payment_intent_id === stripePaymentIntentId
    );
    if (existing) return existing;

    const entry: UserPass = {
      id: this.nextId++,
      user_id: userId,
      kind,
      expires_at: this.refundAware(
        stripePaymentIntentId,
        expiresAt,
        new Date()
      ),
      stripe_payment_intent_id: stripePaymentIntentId,
    };
    this.rows.push(entry);
    return entry;
  }

  clear(): void {
    this.rows.length = 0;
    this.nextId = 1;
  }
}

export default UserPassRepository;
