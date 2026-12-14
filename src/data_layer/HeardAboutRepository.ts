import type { Knex } from 'knex';

const TABLE = 'heard_about_answers';

export interface HeardAboutAskContext {
  accountCreatedAt: Date | null;
  alreadyAsked: boolean;
}

export interface IHeardAboutRepository {
  findAskContext(owner: number): Promise<HeardAboutAskContext | null>;
  recordFirst(owner: number, source: string | null): Promise<boolean>;
  addDetailOnce(owner: number, detail: string): Promise<boolean>;
}

export class HeardAboutRepository implements IHeardAboutRepository {
  constructor(private readonly database: Knex) {}

  async findAskContext(owner: number): Promise<HeardAboutAskContext | null> {
    const row = await this.database('users')
      .leftJoin(TABLE, `${TABLE}.owner`, 'users.id')
      .where('users.id', owner)
      .first('users.created_at as created_at', `${TABLE}.owner as asked_owner`);
    if (row == null) return null;
    return {
      accountCreatedAt:
        row.created_at == null ? null : new Date(row.created_at),
      alreadyAsked: row.asked_owner != null,
    };
  }

  async recordFirst(owner: number, source: string | null): Promise<boolean> {
    const inserted = await this.database(TABLE)
      .insert({ owner, source })
      .onConflict('owner')
      .ignore()
      .returning('owner');
    return inserted.length > 0;
  }

  async addDetailOnce(owner: number, detail: string): Promise<boolean> {
    const updated = await this.database(TABLE)
      .where({ owner })
      .whereNotNull('source')
      .whereNull('detail')
      .update({ detail });
    return updated > 0;
  }
}
