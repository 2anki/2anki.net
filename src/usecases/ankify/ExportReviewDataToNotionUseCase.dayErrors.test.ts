import { vi } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import {
  ExportReviewDataToNotionUseCase,
  NotionExportClient,
} from './ExportReviewDataToNotionUseCase';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';

const clients = {
  findActiveByOwner: vi.fn(async () => ({
    id: 1,
    owner: 42,
    anki_port: 20000,
    anki_connect_api_key: null,
  })),
  touchLastActiveAt: vi.fn(async () => undefined),
} as unknown as AnkifyClientsRepositoryInterface;

const notionRepo = {
  getNotionToken: vi.fn(async () => 'notion-token'),
} as unknown as INotionRepository;

const ankiConnect = {
  getNumCardsReviewedByDay: vi.fn(async () => [
    ['2026-05-05', 3],
    ['2026-05-06', 4],
  ]),
  getReviewMinutesByDay: vi.fn(async () => new Map()),
} as unknown as AnkiConnectClient;

const notionValidationError = new APIResponseError({
  code: APIErrorCode.ValidationError,
  message: 'Reviews is expected to be number.',
  status: 400,
  rawBodyText: '',
  headers: new Headers(),
  additional_data: undefined,
  request_id: undefined,
});

describe('ExportReviewDataToNotionUseCase refused days', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('codes a refused day and warns with the raw Notion text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const create = vi
      .fn()
      .mockRejectedValueOnce(notionValidationError)
      .mockRejectedValueOnce(new Error('socket hang up'));
    const notion = {
      databases: { query: vi.fn(async () => ({ results: [] })) },
      pages: { create },
      getSchema: vi.fn(async () => ({
        properties: { Date: { type: 'date' }, Reviews: { type: 'number' } },
      })),
    } as unknown as NotionExportClient;

    const result = await new ExportReviewDataToNotionUseCase(
      clients,
      notionRepo,
      () => ankiConnect,
      () => notion
    ).execute({ owner: 42, databaseId: 'db-id' });

    expect(result.errors).toEqual(['tracker_property_invalid', 'day_failed']);
    expect(result.exported).toBe(0);
    expect(warn).toHaveBeenCalledWith('[ankify-export] day not exported', {
      date: '2026-05-05',
      code: 'tracker_property_invalid',
      error: 'Reviews is expected to be number.',
    });
    expect(warn).toHaveBeenCalledWith('[ankify-export] day not exported', {
      date: '2026-05-06',
      code: 'day_failed',
      error: 'socket hang up',
    });
  });
});
