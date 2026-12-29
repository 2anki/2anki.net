import { APIErrorCode, APIResponseError } from '@notionhq/client';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';
import { NoActiveAnkifyClientError } from './SendUploadToRacUseCase';

export class NotionNotConnectedError extends Error {
  constructor() {
    super('Notion is not connected for this user');
    this.name = 'NotionNotConnectedError';
  }
}

export interface TrackerSchema {
  properties: Record<string, { type: string; name?: string }>;
}

export const findTrackerPropertyKey = (
  schema: TrackerSchema,
  desiredName: string,
  desiredType: string
): string | null => {
  const target = desiredName.trim().toLowerCase();
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop.type !== desiredType) continue;
    if (key.trim().toLowerCase() === target) return key;
    const innerName = (prop.name ?? '').trim().toLowerCase();
    if (innerName === target) return key;
  }
  return null;
};

export class MissingTrackerSchemaError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`Tracker is missing required columns: ${missing.join(', ')}`);
    this.name = 'MissingTrackerSchemaError';
    this.missing = missing;
  }
}

export interface ExportReviewDataInput {
  owner: number;
  databaseId: string;
  dateRangeDays?: number;
  ankiConnectHost?: string;
  deadline?: AbortSignal;
}

export type ExportDayErrorCode = 'tracker_property_invalid' | 'day_failed';

export interface ExportReviewDataResult {
  exported: number;
  skipped: number;
  errors: ExportDayErrorCode[];
  totalDays: number;
}

const exportDayErrorCode = (error: unknown): ExportDayErrorCode =>
  APIResponseError.isAPIResponseError(error) &&
  error.code === APIErrorCode.ValidationError
    ? 'tracker_property_invalid'
    : 'day_failed';

export interface NotionPagesClient {
  create(params: {
    parent: { database_id: string };
    properties: Record<string, unknown>;
  }): Promise<unknown>;
}

export interface NotionDatabasesClient {
  query(params: {
    database_id: string;
    filter: {
      property: string;
      date: { equals: string } | { on_or_after: string };
    };
    start_cursor?: string;
  }): Promise<{ results: unknown[]; next_cursor?: string | null }>;
}

export interface NotionExportClient {
  databases: NotionDatabasesClient;
  pages: NotionPagesClient;
  getSchema(databaseId: string): Promise<TrackerSchema>;
}

export type NotionClientFactory = (token: string) => NotionExportClient;

export type AnkiConnectFactoryForExport = (
  host: string,
  port: number,
  apiKey: string | null,
  deadline?: AbortSignal
) => AnkiConnectClient;

type ReviewDay = [date: string, reviewCount: number];

interface TrackerKeys {
  dateKey: string;
  reviewsKey: string;
  timeSpentKey: string | null;
}

const singleDayOf = (page: unknown, dateKey: string): string | null => {
  const { properties } = page as {
    properties?: Record<
      string,
      { date?: { start: string; end: string | null } | null }
    >;
  };
  const date = properties?.[dateKey]?.date;
  return date == null || date.end != null ? null : date.start;
};

export class ExportReviewDataToNotionUseCase {
  constructor(
    private readonly clients: AnkifyClientsRepositoryInterface,
    private readonly notionRepo: INotionRepository,
    private readonly ankiConnect: AnkiConnectFactoryForExport,
    private readonly notionClient: NotionClientFactory
  ) {}

  async execute(input: ExportReviewDataInput): Promise<ExportReviewDataResult> {
    if (!input.databaseId || input.databaseId.trim().length === 0) {
      throw new Error('database_id is required');
    }

    const client = await this.clients.findActiveByOwner(input.owner);
    if (client == null) {
      throw new NoActiveAnkifyClientError();
    }
    await this.clients.touchLastActiveAt(client.id);

    const token = await this.notionRepo.getNotionToken(String(input.owner));
    if (token == null || token.trim().length === 0) {
      throw new NotionNotConnectedError();
    }

    const host = input.ankiConnectHost ?? 'localhost';
    const ac = this.ankiConnect(
      host,
      client.anki_port,
      client.anki_connect_api_key,
      input.deadline
    );

    const days = await this.loadReviewDays(ac, input.dateRangeDays);
    const notion = this.notionClient(token);
    if (input.deadline != null) {
      return this.exportUnwrittenDays({
        ac,
        notion,
        databaseId: input.databaseId,
        days,
        deadline: input.deadline,
      });
    }

    const minutesByDay = await this.loadStudyMinutes(ac);
    const keys = await this.resolveSchemaKeys(notion, input.databaseId);
    const result: ExportReviewDataResult = {
      exported: 0,
      skipped: 0,
      errors: [],
      totalDays: days.length,
    };
    for (const [date, reviewCount] of days) {
      await this.exportDay({
        notion,
        databaseId: input.databaseId,
        date,
        reviewCount,
        keys,
        minutesByDay,
        result,
      });
    }
    return result;
  }

  private async exportUnwrittenDays(args: {
    ac: AnkiConnectClient;
    notion: NotionExportClient;
    databaseId: string;
    days: ReviewDay[];
    deadline: AbortSignal;
  }): Promise<ExportReviewDataResult> {
    const { ac, notion, databaseId, days, deadline } = args;
    const keys = await this.resolveSchemaKeys(notion, databaseId);
    const newestFirst = [...days].sort(([a], [b]) => b.localeCompare(a));
    const written = await this.listWrittenDays({
      notion,
      databaseId,
      dateKey: keys.dateKey,
      oldestDay: newestFirst[newestFirst.length - 1]?.[0],
      deadline,
    });
    const unwritten = newestFirst.filter(([date]) => !written.has(date));
    const result: ExportReviewDataResult = {
      exported: 0,
      skipped: days.length - unwritten.length,
      errors: [],
      totalDays: days.length,
    };
    if (unwritten.length === 0) {
      return result;
    }

    const minutesByDay = await this.loadStudyMinutes(ac);
    for (const [date, reviewCount] of unwritten) {
      deadline.throwIfAborted();
      await this.exportDay({
        notion,
        databaseId,
        date,
        reviewCount,
        keys,
        minutesByDay,
        result,
      });
    }
    return result;
  }

  private async listWrittenDays(args: {
    notion: NotionExportClient;
    databaseId: string;
    dateKey: string;
    oldestDay: string | undefined;
    deadline: AbortSignal;
  }): Promise<Set<string>> {
    const { notion, databaseId, dateKey, oldestDay, deadline } = args;
    const written = new Set<string>();
    if (oldestDay == null) {
      return written;
    }
    let cursor: string | undefined;
    do {
      deadline.throwIfAborted();
      const page = await notion.databases.query({
        database_id: databaseId,
        filter: { property: dateKey, date: { on_or_after: oldestDay } },
        start_cursor: cursor,
      });
      for (const row of page.results) {
        const day = singleDayOf(row, dateKey);
        if (day != null) written.add(day);
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor != null);
    return written;
  }

  private async loadReviewDays(
    ac: AnkiConnectClient,
    dateRangeDays: number | undefined
  ): Promise<ReviewDay[]> {
    const raw = await ac.getNumCardsReviewedByDay();
    return dateRangeDays != null && dateRangeDays > 0
      ? raw.slice(-dateRangeDays)
      : raw;
  }

  private async loadStudyMinutes(
    ac: AnkiConnectClient
  ): Promise<Map<string, number>> {
    try {
      return await ac.getReviewMinutesByDay();
    } catch {
      return new Map();
    }
  }

  private async resolveSchemaKeys(
    notion: NotionExportClient,
    databaseId: string
  ): Promise<TrackerKeys> {
    const schema = await notion.getSchema(databaseId);
    const dateKey = findTrackerPropertyKey(schema, 'Date', 'date');
    const reviewsKey = findTrackerPropertyKey(schema, 'Reviews', 'number');
    const timeSpentKey =
      findTrackerPropertyKey(schema, 'Time spent', 'number') ??
      findTrackerPropertyKey(schema, 'Time spent (min)', 'number') ??
      findTrackerPropertyKey(schema, 'Minutes', 'number');

    const missing: string[] = [];
    if (dateKey == null) missing.push('Date');
    if (reviewsKey == null) missing.push('Reviews');
    if (missing.length > 0) {
      throw new MissingTrackerSchemaError(missing);
    }

    return { dateKey: dateKey!, reviewsKey: reviewsKey!, timeSpentKey };
  }

  private async exportDay(args: {
    notion: NotionExportClient;
    databaseId: string;
    date: string;
    reviewCount: number;
    keys: TrackerKeys;
    minutesByDay: Map<string, number>;
    result: ExportReviewDataResult;
  }): Promise<void> {
    const {
      notion,
      databaseId,
      date,
      reviewCount,
      keys,
      minutesByDay,
      result,
    } = args;
    try {
      const existing = await notion.databases.query({
        database_id: databaseId,
        filter: { property: keys.dateKey, date: { equals: date } },
      });
      if (existing.results.length > 0) {
        result.skipped += 1;
        return;
      }
      const properties: Record<string, unknown> = {
        [keys.dateKey]: { date: { start: date } },
        [keys.reviewsKey]: { number: reviewCount },
      };
      if (keys.timeSpentKey != null) {
        const minutes = Math.round(minutesByDay.get(date) ?? 0);
        properties[keys.timeSpentKey] = { number: minutes };
      }
      await notion.pages.create({
        parent: { database_id: databaseId },
        properties,
      });
      result.exported += 1;
    } catch (error) {
      const code = exportDayErrorCode(error);
      console.warn('[ankify-export] day not exported', {
        date,
        code,
        error: (error as Error).message,
      });
      result.errors.push(code);
    }
  }
}
