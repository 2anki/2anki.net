import type { Knex } from 'knex';

import hmacToken from '../lib/misc/hmacToken';
import type MagicTokens from './public/MagicTokens';

export type MagicTokenPurpose = 'login' | 'password_reset' | 'verify_email';

const SIGN_IN_PURPOSES: MagicTokenPurpose[] = ['login', 'password_reset'];
const EMAIL_VERIFICATION_PURPOSES: MagicTokenPurpose[] = ['verify_email'];

export interface MagicTokenRecord {
  owner: number;
  purpose: MagicTokenPurpose;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
}

export interface IMagicTokenRepository {
  create(
    token: string,
    owner: number,
    purpose: MagicTokenPurpose,
    expiresAt: Date
  ): Promise<void>;
  findValidToken(token: string): Promise<MagicTokenRecord | null>;
  findByToken(token: string): Promise<MagicTokenRecord | null>;
  consumeValidToken(token: string): Promise<MagicTokenRecord | null>;
  consumeEmailVerificationToken(
    token: string
  ): Promise<MagicTokenRecord | null>;
  markUsed(token: string): Promise<void>;
  countRecentByOwner(owner: number, since: Date): Promise<number>;
  deleteExpired(): Promise<number>;
}

const now = () => new Date();

function toRecord(row: MagicTokens | undefined): MagicTokenRecord | null {
  if (row == null) {
    return null;
  }
  return {
    owner: row.owner,
    purpose: row.purpose as MagicTokenPurpose,
    created_at: row.created_at,
    expires_at: row.expires_at,
    used_at: row.used_at,
  };
}

export class MagicTokenRepository implements IMagicTokenRepository {
  private readonly table = 'magic_tokens';

  constructor(private readonly database: Knex) {}

  async create(
    token: string,
    owner: number,
    purpose: MagicTokenPurpose,
    expiresAt: Date
  ): Promise<void> {
    await this.database(this.table).insert({
      token: hmacToken(token),
      owner,
      purpose,
      expires_at: expiresAt,
    });
  }

  async findValidToken(token: string): Promise<MagicTokenRecord | null> {
    const row: MagicTokens | undefined = await this.database(this.table)
      .where({ token: hmacToken(token) })
      .whereNull('used_at')
      .where('expires_at', '>', now())
      .first();
    return toRecord(row);
  }

  async findByToken(token: string): Promise<MagicTokenRecord | null> {
    const row: MagicTokens | undefined = await this.database(this.table)
      .where({ token: hmacToken(token) })
      .first();
    return toRecord(row);
  }

  private spendQuery(token: string, purposes: MagicTokenPurpose[], at: Date) {
    return this.database(this.table)
      .where({ token: hmacToken(token) })
      .whereNull('used_at')
      .where('expires_at', '>', at)
      .whereIn('purpose', purposes)
      .update({ used_at: at });
  }

  consumeQuery(token: string, at: Date = now()) {
    return this.spendQuery(token, SIGN_IN_PURPOSES, at);
  }

  emailVerificationConsumeQuery(token: string, at: Date = now()) {
    return this.spendQuery(token, EMAIL_VERIFICATION_PURPOSES, at);
  }

  private async readSpent(
    spent: number,
    token: string
  ): Promise<MagicTokenRecord | null> {
    if (spent !== 1) {
      return null;
    }
    return this.findByToken(token);
  }

  async consumeValidToken(token: string): Promise<MagicTokenRecord | null> {
    return this.readSpent(await this.consumeQuery(token), token);
  }

  async consumeEmailVerificationToken(
    token: string
  ): Promise<MagicTokenRecord | null> {
    return this.readSpent(
      await this.emailVerificationConsumeQuery(token),
      token
    );
  }

  async markUsed(token: string): Promise<void> {
    await this.database(this.table)
      .where({ token: hmacToken(token) })
      .update({ used_at: this.database.fn.now() });
  }

  async countRecentByOwner(owner: number, since: Date): Promise<number> {
    const result = await this.database(this.table)
      .where({ owner })
      .where('created_at', '>=', since)
      .count<{ count: string | number }[]>('* as count')
      .first();
    return Number(result?.count ?? 0);
  }

  async deleteExpired(): Promise<number> {
    return this.database(this.table)
      .where('expires_at', '<=', this.database.fn.now())
      .del();
  }
}

interface InMemoryMagicTokenRow extends MagicTokenRecord {
  tokenHash: string;
}

function inMemoryRecord(row: InMemoryMagicTokenRow): MagicTokenRecord {
  return {
    owner: row.owner,
    purpose: row.purpose,
    created_at: row.created_at,
    expires_at: row.expires_at,
    used_at: row.used_at,
  };
}

export class InMemoryMagicTokenRepository implements IMagicTokenRepository {
  private readonly rows: InMemoryMagicTokenRow[] = [];

  private now: Date = new Date();

  private rowFor(token: string): InMemoryMagicTokenRow | undefined {
    const tokenHash = hmacToken(token);
    return this.rows.find((r) => r.tokenHash === tokenHash);
  }

  private isLive(row: InMemoryMagicTokenRow): boolean {
    return row.used_at == null && row.expires_at > this.now;
  }

  setNow(date: Date): void {
    this.now = date;
  }

  async create(
    token: string,
    owner: number,
    purpose: MagicTokenPurpose,
    expiresAt: Date
  ): Promise<void> {
    this.rows.push({
      tokenHash: hmacToken(token),
      owner,
      purpose,
      created_at: new Date(this.now),
      expires_at: expiresAt,
      used_at: null,
    });
  }

  async findValidToken(token: string): Promise<MagicTokenRecord | null> {
    const row = this.rowFor(token);
    if (row == null || !this.isLive(row)) {
      return null;
    }
    return inMemoryRecord(row);
  }

  async findByToken(token: string): Promise<MagicTokenRecord | null> {
    const row = this.rowFor(token);
    return row == null ? null : inMemoryRecord(row);
  }

  private spend(
    token: string,
    purposes: MagicTokenPurpose[]
  ): MagicTokenRecord | null {
    const row = this.rowFor(token);
    if (row == null || !this.isLive(row) || !purposes.includes(row.purpose)) {
      return null;
    }
    row.used_at = new Date(this.now);
    return inMemoryRecord(row);
  }

  async consumeValidToken(token: string): Promise<MagicTokenRecord | null> {
    return this.spend(token, SIGN_IN_PURPOSES);
  }

  async consumeEmailVerificationToken(
    token: string
  ): Promise<MagicTokenRecord | null> {
    return this.spend(token, EMAIL_VERIFICATION_PURPOSES);
  }

  async markUsed(token: string): Promise<void> {
    const row = this.rowFor(token);
    if (row != null) {
      row.used_at = new Date(this.now);
    }
  }

  async countRecentByOwner(owner: number, since: Date): Promise<number> {
    return this.rows.filter((r) => r.owner === owner && r.created_at >= since)
      .length;
  }

  async deleteExpired(): Promise<number> {
    const before = this.rows.length;
    const kept = this.rows.filter((r) => r.expires_at > this.now);
    this.rows.length = 0;
    this.rows.push(...kept);
    return before - this.rows.length;
  }

  clear(): void {
    this.rows.length = 0;
  }
}
