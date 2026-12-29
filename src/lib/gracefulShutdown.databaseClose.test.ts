import { vi } from 'vitest';
vi.mock('./conversionPool', async () => {
  const actual =
    await vi.importActual<typeof import('./conversionPool')>(
      './conversionPool'
    );
  return {
    __esModule: true,
    shutdownConversionPool: vi.fn().mockResolvedValue(undefined),
    describeConversionPool: vi.fn(),
    POOL_CLOSE_TIMEOUT_MS: actual.POOL_CLOSE_TIMEOUT_MS,
  };
});

import type http from 'http';
import type { Knex } from 'knex';
import {
  DATABASE_CLOSE_AFTER_STALLED_EXPORT_MS,
  gracefulShutdown,
  resetGracefulShutdownStateForTesting,
} from './gracefulShutdown';
import { resetAnkifyExportScheduler } from './ankify/scheduler/instance';

describe('gracefulShutdown database close', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetGracefulShutdownStateForTesting();
    resetAnkifyExportScheduler();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for a slow database pool to close when no export is stalled', async () => {
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const server = {
      close: (cb?: () => void) => cb?.(),
      closeIdleConnections: () => undefined,
    } as unknown as http.Server;
    const slowCloseMs = DATABASE_CLOSE_AFTER_STALLED_EXPORT_MS + 1_000;
    const destroy = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, slowCloseMs))
    );

    const done = gracefulShutdown('SIGINT', server, {
      destroy,
    } as unknown as Knex);
    await vi.advanceTimersByTimeAsync(DATABASE_CLOSE_AFTER_STALLED_EXPORT_MS);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    await done;

    expect(exitSpy.mock.calls).toEqual([[0]]);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
