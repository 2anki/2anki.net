import type { Knex } from 'knex';

import type { HeardAboutNote } from '../types/ops/HeardAbout';

const TABLE = 'heard_about_answers';
const UTC_MONTH = `to_char(?? at time zone 'UTC', 'YYYY-MM')`;

export interface HeardAboutCountRow {
  month: string;
  country: string | null;
  source: string | null;
  count: string | number;
}

export interface IHeardAboutReportRepository {
  countByMonthAndCountry(): Promise<HeardAboutCountRow[]>;
  listNotes(limit: number): Promise<HeardAboutNote[]>;
}

export interface HeardAboutAskContext {
  accountCreatedAt: Date | null;
  alreadyAsked: boolean;
}

export interface IHeardAboutRepository {
  findAskContext(owner: number): Promise<HeardAboutAskContext | null>;
  recordFirst(owner: number, source: string | null): Promise<boolean>;
  addDetailOnce(owner: number, detail: string): Promise<boolean>;
}

export class HeardAboutRepository
  implements IHeardAboutRepository, IHeardAboutReportRepository
{
  constructor(private readonly database: Knex) {}

  private answersWithAccount() {
    return this.database(TABLE).innerJoin(
      'users',
      'users.id',
      `${TABLE}.owner`
    );
  }

  buildCountsQuery() {
    return this.answersWithAccount()
      .select(
        this.database.raw(`${UTC_MONTH} as month`, [`${TABLE}.created_at`]),
        'users.signup_country as country',
        `${TABLE}.source as source`
      )
      .count('* as count')
      .groupByRaw(UTC_MONTH, [`${TABLE}.created_at`])
      .groupBy('users.signup_country', `${TABLE}.source`)
      .orderBy([
        { column: 'month', order: 'desc' },
        { column: 'users.signup_country', order: 'asc' },
      ]);
  }

  buildNotesQuery(limit: number) {
    return this.answersWithAccount()
      .select(
        this.database.raw(`${UTC_MONTH} as month`, [`${TABLE}.created_at`]),
        'users.signup_country as country',
        `${TABLE}.source as source`,
        `${TABLE}.detail as detail`
      )
      .whereNotNull(`${TABLE}.detail`)
      .orderBy(`${TABLE}.created_at`, 'desc')
      .limit(limit);
  }

  async countByMonthAndCountry(): Promise<HeardAboutCountRow[]> {
    return (await this.buildCountsQuery()) as unknown as HeardAboutCountRow[];
  }

  async listNotes(limit: number): Promise<HeardAboutNote[]> {
    return (await this.buildNotesQuery(limit)) as unknown as HeardAboutNote[];
  }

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
