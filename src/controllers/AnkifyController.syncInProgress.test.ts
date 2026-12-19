import { vi } from 'vitest';
import { Request, Response } from 'express';

import AnkifyController from './AnkifyController';
import {
  AnkifySyncAlreadyRunning,
  SyncNotionPageToRacUseCase,
} from '../usecases/ankify/SyncNotionPageToRacUseCase';
import {
  AnkifySyncInProgressError,
  RefreshAnkifySubscriptionUseCase,
} from '../usecases/ankify/RefreshAnkifySubscriptionUseCase';

const SYNC_IN_PROGRESS_BODY = {
  message: 'A sync is already running for this deck.',
  code: 'sync_in_progress',
};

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
    set: vi.fn(() => res),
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

describe('AnkifyController when a sync of the subscription is already running', () => {
  test('subscribeNotionPage answers 409 sync_in_progress', async () => {
    const controller = makeController(
      { execute: vi.fn(async () => new AnkifySyncAlreadyRunning(7)) },
      { execute: vi.fn() }
    );
    const { res, captured } = makeResponse();

    await controller.subscribeNotionPage(
      { body: { notion_page_id: 'page-abc' } } as unknown as Request,
      res
    );

    expect(captured).toEqual({ status: 409, body: SYNC_IN_PROGRESS_BODY });
  });

  test('refreshSubscription answers 409 sync_in_progress', async () => {
    const controller = makeController(
      { execute: vi.fn() },
      {
        execute: vi.fn(async () => {
          throw new AnkifySyncInProgressError();
        }),
      }
    );
    const { res, captured } = makeResponse();

    await controller.refreshSubscription(
      { params: { id: '7' } } as unknown as Request,
      res
    );

    expect(captured).toEqual({ status: 409, body: SYNC_IN_PROGRESS_BODY });
  });
});
