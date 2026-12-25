import { vi } from 'vitest';
import { Request, Response } from 'express';

import AnkifyController from './AnkifyController';
import type { AnkifyNotionSubscription } from '../entities/ankify';
import type {
  SyncNotionPageResult,
  SyncNotionPageToRacUseCase,
} from '../usecases/ankify/SyncNotionPageToRacUseCase';
import type { RefreshAnkifySubscriptionUseCase } from '../usecases/ankify/RefreshAnkifySubscriptionUseCase';

const RAW_CARD_ERROR =
  '1 card failed: Could not find block with ID: 5f2c. request_id 9f1c-secret';

const storedSubscription: AnkifyNotionSubscription = {
  id: 7,
  owner: 42,
  ankify_client_id: 3,
  notion_page_id: 'page-abc',
  notion_page_title: 'Page',
  notion_page_url: null,
  notion_page_icon: null,
  target_deck: 'Deck',
  enabled: true,
  last_polled_at: new Date('2026-12-25T10:00:00Z'),
  last_synced_at: new Date('2026-12-25T10:00:00Z'),
  last_error: RAW_CARD_ERROR,
  created_at: new Date('2026-12-01T10:00:00Z'),
  updated_at: new Date('2026-12-25T10:00:00Z'),
};

const syncResult = {
  subscription: storedSubscription,
  created: 0,
  updated: 0,
  conflicts: 0,
  unchanged: 0,
  errors: [],
  ankiWebSync: 'skipped',
  ankiWebSyncError: null,
  diagnostic: null,
} as unknown as SyncNotionPageResult;

const makeResponse = () => {
  const captured: { status: number; body: unknown } = {
    status: 200,
    body: undefined,
  };
  const res = {
    locals: { owner: 42 },
    status: vi.fn((code: number) => {
      captured.status = code;
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      captured.body = payload;
      return res;
    }),
  } as unknown as Response;
  return { res, captured };
};

const makeController = (
  syncUseCase: Pick<SyncNotionPageToRacUseCase, 'execute'>,
  refreshUseCase: Pick<RefreshAnkifySubscriptionUseCase, 'execute'>
) => {
  const stubs: unknown[] = Array.from({ length: 35 }, () => ({}));
  stubs[10] = syncUseCase;
  stubs[13] = refreshUseCase;
  return new AnkifyController(
    ...(stubs as ConstructorParameters<typeof AnkifyController>)
  );
};

describe('AnkifyController subscription responses after a sync', () => {
  test('subscribeNotionPage returns the coded status, not the stored card error', async () => {
    const controller = makeController(
      { execute: vi.fn(async () => syncResult) },
      { execute: vi.fn() }
    );
    const { res, captured } = makeResponse();

    await controller.subscribeNotionPage(
      { body: { notion_page_id: 'page-abc' } } as unknown as Request,
      res
    );

    expect(captured.status).toBe(200);
    expect(JSON.stringify(captured.body)).not.toContain('9f1c-secret');
    expect(captured.body).toMatchObject({
      subscription: {
        id: 7,
        notion_page_id: 'page-abc',
        last_error: 'sync_failed',
      },
    });
  });

  test('refreshSubscription returns the coded status, not the stored card error', async () => {
    const controller = makeController(
      { execute: vi.fn() },
      { execute: vi.fn(async () => syncResult) }
    );
    const { res, captured } = makeResponse();

    await controller.refreshSubscription(
      { params: { id: '7' } } as unknown as Request,
      res
    );

    expect(captured.status).toBe(200);
    expect(JSON.stringify(captured.body)).not.toContain('9f1c-secret');
    expect(captured.body).toMatchObject({
      subscription: {
        id: 7,
        notion_page_id: 'page-abc',
        last_error: 'sync_failed',
      },
    });
  });
});
