import type { Knex } from 'knex';

import { LOW_RATING_MAX } from '../lib/feedback/lowRating';
import type { ConversionOutcome } from '../lib/feedback/ratedConversion';
import type {
  EmojiFeedbackCommentEntry,
  EmojiFeedbackRatingCount,
} from '../types/ops/feedbackRows';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const startOfUtcDay = (day: Date): Date =>
  new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));

export type { EmojiFeedbackCommentEntry, EmojiFeedbackRatingCount };

interface EmojiFeedbackEntry {
  rating: number;
  comment: string | null;
  page: string;
  email: string | null;
  owner?: number | null;
  jobId?: number | null;
  uploadId?: number | null;
  inputFormat?: string | null;
  fileFormat?: string | null;
  outcome?: ConversionOutcome | null;
}

export interface EmojiFeedbackFollowUp {
  comment: string | null;
  email: string | null;
}

export interface EmojiFeedbackFollowUpTarget {
  rating: number;
  page: string;
  owner: number | null;
}

export interface IEmojiFeedbackRepository {
  insert(entry: EmojiFeedbackEntry): Promise<number | null>;
  attachFollowUp(
    id: number,
    followUp: EmojiFeedbackFollowUp
  ): Promise<EmojiFeedbackFollowUpTarget | null>;
  countByRating(
    since: Date,
    page?: string
  ): Promise<EmojiFeedbackRatingCount[]>;
  recentComments(limit: number): Promise<EmojiFeedbackCommentEntry[]>;
  countLowRatingsFromEmailOnDay(email: string, day: Date): Promise<number>;
}

interface RatingRow {
  rating: number;
  count: string | number;
}

interface CommentRow {
  rating: number;
  comment: string;
  page: string;
  file_format: string | null;
  outcome: string | null;
  created_at: Date | string;
}

const toIso = (value: Date | string): string =>
  typeof value === 'string' ? value : value.toISOString();

export class EmojiFeedbackRepository implements IEmojiFeedbackRepository {
  private readonly table = 'emoji_feedback';

  constructor(private readonly database: Knex) {}

  buildInsertQuery(entry: EmojiFeedbackEntry): Knex.QueryBuilder {
    return this.database(this.table).insert({
      rating: entry.rating,
      comment: entry.comment,
      page: entry.page,
      email: entry.email,
      owner: entry.owner ?? null,
      job_id: entry.jobId ?? null,
      upload_id: entry.uploadId ?? null,
      input_format: entry.inputFormat ?? null,
      file_format: entry.fileFormat ?? null,
      outcome: entry.outcome ?? null,
    });
  }

  async insert(entry: EmojiFeedbackEntry): Promise<number | null> {
    const rows = await this.buildInsertQuery(entry).returning('id');
    const first = rows?.[0] as { id?: number } | number | undefined;
    const id = typeof first === 'object' ? first?.id : first;
    return typeof id === 'number' ? id : null;
  }

  // A rating row takes its comment and email once; a second call finds the row
  // already filled and changes nothing.
  async attachFollowUp(
    id: number,
    followUp: EmojiFeedbackFollowUp
  ): Promise<EmojiFeedbackFollowUpTarget | null> {
    const rows = await this.database(this.table)
      .where('id', id)
      .whereNull('comment')
      .whereNull('email')
      .update({ comment: followUp.comment, email: followUp.email })
      .returning(['rating', 'page', 'owner']);
    const row = rows?.[0] as
      | { rating: number; page: string; owner: number | null }
      | undefined;
    return row == null
      ? null
      : { rating: row.rating, page: row.page, owner: row.owner };
  }

  async countByRating(
    since: Date,
    page?: string
  ): Promise<EmojiFeedbackRatingCount[]> {
    const query = this.database(this.table)
      .select('rating')
      .count<RatingRow[]>('* as count')
      .where('created_at', '>=', since);
    if (page != null) query.andWhere('page', page);
    const rows = await query.groupBy('rating').orderBy('rating', 'asc');
    return rows.map((row) => ({
      rating: row.rating,
      count: Number(row.count),
    }));
  }

  buildRecentCommentsQuery(limit: number): Knex.QueryBuilder<CommentRow> {
    return this.database<CommentRow>(this.table)
      .select(
        'rating',
        'comment',
        'page',
        'file_format',
        'outcome',
        'created_at'
      )
      .whereNotNull('comment')
      .andWhere('comment', '!=', '')
      .orderBy('created_at', 'desc')
      .limit(limit);
  }

  async recentComments(limit: number): Promise<EmojiFeedbackCommentEntry[]> {
    const rows: CommentRow[] = await this.buildRecentCommentsQuery(limit);
    return rows.map((row) => ({
      rating: row.rating,
      comment: row.comment,
      page: row.page,
      file_format: row.file_format,
      outcome: row.outcome,
      created_at: toIso(row.created_at),
    }));
  }

  buildLowRatingsFromEmailOnDayQuery(
    email: string,
    day: Date
  ): Knex.QueryBuilder {
    const start = startOfUtcDay(day);
    const end = new Date(start.getTime() + MS_PER_DAY);
    return this.database(this.table)
      .whereRaw('LOWER(TRIM(email)) = LOWER(?)', [email.trim()])
      .andWhere('rating', '<=', LOW_RATING_MAX)
      .andWhere('created_at', '>=', start)
      .andWhere('created_at', '<', end)
      .count('* as count')
      .first();
  }

  async countLowRatingsFromEmailOnDay(
    email: string,
    day: Date
  ): Promise<number> {
    const row = await this.buildLowRatingsFromEmailOnDayQuery(email, day);
    return Number(row?.count ?? 0);
  }
}

interface InMemoryEmojiFeedbackRow extends EmojiFeedbackEntry {
  created_at: Date;
}

export class InMemoryEmojiFeedbackRepository implements IEmojiFeedbackRepository {
  private readonly rows: InMemoryEmojiFeedbackRow[] = [];

  async insert(entry: EmojiFeedbackEntry): Promise<number | null> {
    this.rows.push({ ...entry, created_at: new Date() });
    return this.rows.length;
  }

  async attachFollowUp(
    id: number,
    followUp: EmojiFeedbackFollowUp
  ): Promise<EmojiFeedbackFollowUpTarget | null> {
    const row = this.rows[id - 1];
    if (row == null || row.comment != null || row.email != null) return null;
    row.comment = followUp.comment;
    row.email = followUp.email;
    return { rating: row.rating, page: row.page, owner: row.owner ?? null };
  }

  async countByRating(
    since: Date,
    page?: string
  ): Promise<EmojiFeedbackRatingCount[]> {
    const counts = new Map<number, number>();
    for (const row of this.rows) {
      if (row.created_at >= since && (page == null || row.page === page)) {
        counts.set(row.rating, (counts.get(row.rating) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([rating, count]) => ({ rating, count }))
      .sort((a, b) => a.rating - b.rating);
  }

  async recentComments(limit: number): Promise<EmojiFeedbackCommentEntry[]> {
    return this.rows
      .filter(
        (r): r is InMemoryEmojiFeedbackRow & { comment: string } =>
          r.comment != null && r.comment !== ''
      )
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
      .slice(0, limit)
      .map((r) => ({
        rating: r.rating,
        comment: r.comment,
        page: r.page,
        file_format: r.fileFormat ?? null,
        outcome: r.outcome ?? null,
        created_at: r.created_at.toISOString(),
      }));
  }

  async countLowRatingsFromEmailOnDay(
    email: string,
    day: Date
  ): Promise<number> {
    const normalized = email.trim().toLowerCase();
    const start = startOfUtcDay(day);
    const end = new Date(start.getTime() + MS_PER_DAY);
    return this.rows.filter(
      (r) =>
        r.email != null &&
        r.email.trim().toLowerCase() === normalized &&
        r.rating <= LOW_RATING_MAX &&
        r.created_at >= start &&
        r.created_at < end
    ).length;
  }
}
