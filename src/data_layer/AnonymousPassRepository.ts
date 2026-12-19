import type { Knex } from 'knex';
import type { PassKind } from './UserPassRepository';
import {
  refundAwareExpiry,
  whereNotRefunded,
} from './RefundedPaymentIntentsRepository';

export interface AnonymousPass {
  id: number;
  stripe_session_id: string;
  kind: PassKind;
  expires_at: Date;
  payment_intent_id: string;
  claimed_by_user_id: number | null;
  buyer_email_hash: string | null;
  activated_at: Date | null;
}

export interface AnonymousPassWindowRow {
  id: number;
  kind: string;
  createdAt: Date;
  expiresAt: Date;
  claimedByUserId: number | null;
}

export interface AnonymousPassInsert {
  stripeSessionId: string;
  kind: PassKind;
  expiresAt: Date;
  paymentIntentId: string;
  buyerEmailHash?: string | null;
}

export interface AnonymousPassInsertResult {
  pass: AnonymousPass;
  inserted: boolean;
}

export interface IAnonymousPassRepository {
  findBySessionId(stripeSessionId: string): Promise<AnonymousPass | null>;
  findActive(stripeSessionId: string, now: Date): Promise<AnonymousPass | null>;
  insert(params: AnonymousPassInsert): Promise<AnonymousPassInsertResult>;
  findById(id: number, trx?: Knex.Transaction): Promise<AnonymousPass | null>;
  findUnclaimedByBuyerEmailHash(
    buyerEmailHash: string,
    now: Date
  ): Promise<AnonymousPass[]>;
  findUnclaimedWithoutEmailHash(now: Date): Promise<AnonymousPass[]>;
  setBuyerEmailHash(id: number, buyerEmailHash: string): Promise<void>;
  claim(id: number, userId: number, trx?: Knex.Transaction): Promise<boolean>;
  unclaim(id: number, trx?: Knex.Transaction): Promise<void>;
  activate(
    id: number,
    activatedAt: Date,
    expiresAt: Date,
    trx?: Knex.Transaction
  ): Promise<AnonymousPass | null>;
}

interface AnonymousPassRow {
  id: number;
  stripe_session_id: string;
  kind: string;
  expires_at: Date;
  payment_intent_id: string;
  claimed_by_user_id: number | null;
  buyer_email_hash: string | null;
  activated_at: Date | null;
}

function toDate(value: Date | string | null): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

function toAnonymousPass(row: AnonymousPassRow): AnonymousPass {
  return {
    id: row.id,
    stripe_session_id: row.stripe_session_id,
    kind: row.kind as PassKind,
    expires_at:
      row.expires_at instanceof Date
        ? row.expires_at
        : new Date(row.expires_at),
    payment_intent_id: row.payment_intent_id,
    claimed_by_user_id: row.claimed_by_user_id ?? null,
    buyer_email_hash: row.buyer_email_hash ?? null,
    activated_at: toDate(row.activated_at ?? null),
  };
}

export class AnonymousPassRepository implements IAnonymousPassRepository {
  private readonly table = 'anonymous_passes';

  constructor(private readonly database: Knex) {}

  async findBySessionId(
    stripeSessionId: string
  ): Promise<AnonymousPass | null> {
    const row = await this.database<AnonymousPassRow>(this.table)
      .where('stripe_session_id', stripeSessionId)
      .first();
    return row ? toAnonymousPass(row) : null;
  }

  async findActive(
    stripeSessionId: string,
    now: Date
  ): Promise<AnonymousPass | null> {
    const row = await this.database<AnonymousPassRow>(this.table)
      .where('stripe_session_id', stripeSessionId)
      .where('expires_at', '>', now)
      .whereNull('claimed_by_user_id')
      .first();
    return row ? toAnonymousPass(row) : null;
  }

  buildInsertQuery(params: AnonymousPassInsert) {
    return this.database<AnonymousPassRow>(this.table)
      .insert({
        stripe_session_id: params.stripeSessionId,
        kind: params.kind,
        expires_at: refundAwareExpiry(
          this.database,
          params.paymentIntentId,
          params.expiresAt
        ) as unknown as Date,
        payment_intent_id: params.paymentIntentId,
        buyer_email_hash: params.buyerEmailHash ?? null,
      })
      .onConflict('stripe_session_id')
      .ignore()
      .returning('*');
  }

  async insert(
    params: AnonymousPassInsert
  ): Promise<AnonymousPassInsertResult> {
    const [row]: AnonymousPassRow[] = await this.buildInsertQuery(params);
    if (row != null) {
      return { pass: toAnonymousPass(row), inserted: true };
    }
    const existing = await this.findBySessionId(params.stripeSessionId);
    if (existing == null) {
      throw new Error('anonymous pass insert conflicted but no row was found');
    }
    return { pass: existing, inserted: false };
  }

  async findByPaymentIntentId(
    paymentIntentId: string
  ): Promise<AnonymousPass[]> {
    const rows = await this.database<AnonymousPassRow>(this.table)
      .where('payment_intent_id', paymentIntentId)
      .orderBy('id', 'asc');
    return rows.map(toAnonymousPass);
  }

  buildEndByPaymentIntentIdQuery(paymentIntentId: string, now: Date) {
    return this.database<AnonymousPassRow>(this.table)
      .where('payment_intent_id', paymentIntentId)
      .where('expires_at', '>', now)
      .update({ expires_at: now })
      .returning('*');
  }

  // Moves expires_at back to `now` for passes bought with this payment intent
  // that are still running. An ended anonymous pass can no longer be
  // validated, activated or claimed, and a redelivered webhook is a no-op.
  async endByPaymentIntentId(
    paymentIntentId: string,
    now: Date
  ): Promise<AnonymousPass[]> {
    const rows: AnonymousPassRow[] = await this.buildEndByPaymentIntentIdQuery(
      paymentIntentId,
      now
    );
    return rows.map(toAnonymousPass);
  }

  async listActiveInWindow(
    since: Date,
    until: Date
  ): Promise<AnonymousPassWindowRow[]> {
    const rows = await this.database(this.table)
      .select('id', 'kind', 'created_at', 'expires_at', 'claimed_by_user_id')
      .where('expires_at', '>=', since)
      .where('created_at', '<=', until);
    return rows.map((row) => ({
      id: Number(row.id),
      kind: String(row.kind),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at
          : new Date(row.created_at),
      expiresAt:
        row.expires_at instanceof Date
          ? row.expires_at
          : new Date(row.expires_at),
      claimedByUserId:
        row.claimed_by_user_id == null ? null : Number(row.claimed_by_user_id),
    }));
  }

  async findUnclaimedByBuyerEmailHash(
    buyerEmailHash: string,
    now: Date
  ): Promise<AnonymousPass[]> {
    const rows = await this.database<AnonymousPassRow>(this.table)
      .where('buyer_email_hash', buyerEmailHash)
      .whereNull('claimed_by_user_id')
      .where('expires_at', '>', now)
      .orderBy('expires_at', 'desc');
    return rows.map(toAnonymousPass);
  }

  async findUnclaimedWithoutEmailHash(now: Date): Promise<AnonymousPass[]> {
    const rows = await this.database<AnonymousPassRow>(this.table)
      .whereNull('buyer_email_hash')
      .whereNull('claimed_by_user_id')
      .where('expires_at', '>', now)
      .orderBy('id', 'asc');
    return rows.map(toAnonymousPass);
  }

  async setBuyerEmailHash(id: number, buyerEmailHash: string): Promise<void> {
    await this.database(this.table)
      .where({ id })
      .whereNull('buyer_email_hash')
      .update({ buyer_email_hash: buyerEmailHash });
  }

  buildClaimQuery(id: number, userId: number, executor: Knex = this.database) {
    return whereNotRefunded(
      executor(this.table).where({ id }).whereNull('claimed_by_user_id'),
      `${this.table}.payment_intent_id`
    ).update({ claimed_by_user_id: userId });
  }

  // A refunded pass cannot be claimed: the refund check sits in the same
  // UPDATE, so a claim racing the refund webhook either lands first (and the
  // refund then ends the claimed pass) or is refused.
  async claim(
    id: number,
    userId: number,
    trx?: Knex.Transaction
  ): Promise<boolean> {
    const updated = await this.buildClaimQuery(id, userId, trx);
    return updated === 1;
  }

  async unclaim(id: number, trx?: Knex.Transaction): Promise<void> {
    await (trx ?? this.database)(this.table)
      .where({ id })
      .update({ claimed_by_user_id: null });
  }

  buildActivateQuery(
    id: number,
    activatedAt: Date,
    expiresAt: Date,
    executor: Knex = this.database
  ) {
    return whereNotRefunded(
      executor(this.table)
        .where({ id })
        .whereNull('activated_at')
        .where('expires_at', '>', activatedAt),
      `${this.table}.payment_intent_id`
    ).update({ activated_at: activatedAt, expires_at: expiresAt });
  }

  // Activation pushes expires_at forward, so it must never touch a pass that
  // has already ended (claim window lapsed or refunded) — otherwise it would
  // re-open access the refund just closed.
  async activate(
    id: number,
    activatedAt: Date,
    expiresAt: Date,
    trx?: Knex.Transaction
  ): Promise<AnonymousPass | null> {
    await this.buildActivateQuery(id, activatedAt, expiresAt, trx);
    return this.findById(id, trx);
  }

  async findById(
    id: number,
    trx?: Knex.Transaction
  ): Promise<AnonymousPass | null> {
    const row = await (trx ?? this.database)<AnonymousPassRow>(this.table)
      .where({ id })
      .first();
    return row ? toAnonymousPass(row) : null;
  }
}

export class InMemoryAnonymousPassRepository implements IAnonymousPassRepository {
  private readonly rows: AnonymousPass[] = [];
  private nextId = 1;

  // Payment intents already fully refunded; mirrors refunded_payment_intents.
  constructor(
    private readonly refundedIntents: ReadonlySet<string> = new Set()
  ) {}

  async findBySessionId(
    stripeSessionId: string
  ): Promise<AnonymousPass | null> {
    return (
      this.rows.find((r) => r.stripe_session_id === stripeSessionId) ?? null
    );
  }

  async findActive(
    stripeSessionId: string,
    now: Date
  ): Promise<AnonymousPass | null> {
    const row = this.rows.find(
      (r) =>
        r.stripe_session_id === stripeSessionId &&
        r.expires_at > now &&
        r.claimed_by_user_id == null
    );
    return row ?? null;
  }

  async insert(
    params: AnonymousPassInsert
  ): Promise<AnonymousPassInsertResult> {
    const existing = this.rows.find(
      (r) => r.stripe_session_id === params.stripeSessionId
    );
    if (existing) return { pass: existing, inserted: false };

    const entry: AnonymousPass = {
      id: this.nextId++,
      stripe_session_id: params.stripeSessionId,
      kind: params.kind,
      expires_at: this.refundedIntents.has(params.paymentIntentId)
        ? new Date(Math.min(params.expiresAt.getTime(), Date.now()))
        : params.expiresAt,
      payment_intent_id: params.paymentIntentId,
      claimed_by_user_id: null,
      buyer_email_hash: params.buyerEmailHash ?? null,
      activated_at: null,
    };
    this.rows.push(entry);
    return { pass: entry, inserted: true };
  }

  async findByPaymentIntentId(
    paymentIntentId: string
  ): Promise<AnonymousPass[]> {
    return this.rows.filter((r) => r.payment_intent_id === paymentIntentId);
  }

  async endByPaymentIntentId(
    paymentIntentId: string,
    now: Date
  ): Promise<AnonymousPass[]> {
    const ended: AnonymousPass[] = [];
    for (const row of this.rows) {
      if (row.payment_intent_id === paymentIntentId && row.expires_at > now) {
        row.expires_at = now;
        ended.push(row);
      }
    }
    return ended;
  }

  async findUnclaimedByBuyerEmailHash(
    buyerEmailHash: string,
    now: Date
  ): Promise<AnonymousPass[]> {
    return this.rows.filter(
      (r) =>
        r.buyer_email_hash === buyerEmailHash &&
        r.claimed_by_user_id == null &&
        r.expires_at > now
    );
  }

  async findUnclaimedWithoutEmailHash(now: Date): Promise<AnonymousPass[]> {
    return this.rows.filter(
      (r) =>
        r.buyer_email_hash == null &&
        r.claimed_by_user_id == null &&
        r.expires_at > now
    );
  }

  async setBuyerEmailHash(id: number, buyerEmailHash: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row && row.buyer_email_hash == null) {
      row.buyer_email_hash = buyerEmailHash;
    }
  }

  async claim(id: number, userId: number): Promise<boolean> {
    const row = this.rows.find((r) => r.id === id);
    if (row == null || row.claimed_by_user_id != null) return false;
    if (this.refundedIntents.has(row.payment_intent_id)) return false;
    row.claimed_by_user_id = userId;
    return true;
  }

  async unclaim(id: number): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) row.claimed_by_user_id = null;
  }

  async activate(
    id: number,
    activatedAt: Date,
    expiresAt: Date
  ): Promise<AnonymousPass | null> {
    const row = this.rows.find((r) => r.id === id);
    if (row == null) return null;
    if (
      row.activated_at == null &&
      row.expires_at > activatedAt &&
      !this.refundedIntents.has(row.payment_intent_id)
    ) {
      row.activated_at = activatedAt;
      row.expires_at = expiresAt;
    }
    return row;
  }

  async findById(id: number): Promise<AnonymousPass | null> {
    return this.rows.find((r) => r.id === id) ?? null;
  }

  clear(): void {
    this.rows.length = 0;
    this.nextId = 1;
  }
}

export default AnonymousPassRepository;
