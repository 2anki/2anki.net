import {
  resolveConversionWorkers,
  describeConversionPool,
  shutdownConversionPool,
  resetConversionPoolForTesting,
  runConversion,
  runUploadGeneration,
  runDocxToHtml,
  CHAT_DOCX_RUN_LIMIT_MS,
  CHAT_DOCX_RSS_HEADROOM_BYTES,
  POOL_CLOSE_TIMEOUT_MS,
  MAX_OLD_GENERATION_SIZE_MB,
  type ConversionWorkerRequest,
} from './conversionPool';
import { ConversionProcessPool } from './conversionProcessPool';
import type { UploadGenerationTask } from '../usecases/uploads/uploadGenerationTypes';
import { WORKER_TERMINATION_MESSAGE } from './workerTermination';

describe('resolveConversionWorkers', () => {
  const previous = process.env.CONVERSION_WORKERS;

  afterEach(() => {
    if (previous === undefined) {
      delete process.env.CONVERSION_WORKERS;
    } else {
      process.env.CONVERSION_WORKERS = previous;
    }
  });

  it('defaults to 6 when env is unset', () => {
    delete process.env.CONVERSION_WORKERS;
    expect(resolveConversionWorkers()).toBe(6);
  });

  it('respects a valid CONVERSION_WORKERS override', () => {
    process.env.CONVERSION_WORKERS = '2';
    expect(resolveConversionWorkers()).toBe(2);
  });

  it('falls back to 6 when env is non-numeric or below 1', () => {
    process.env.CONVERSION_WORKERS = '0';
    expect(resolveConversionWorkers()).toBe(6);
    process.env.CONVERSION_WORKERS = 'banana';
    expect(resolveConversionWorkers()).toBe(6);
  });
});

describe('conversion pool public API', () => {
  afterEach(() => {
    resetConversionPoolForTesting();
  });

  it('describes nothing before the pool is initialised', () => {
    resetConversionPoolForTesting();
    expect(describeConversionPool()).toBeNull();
  });

  it('shutting down an uninitialised pool is a no-op', async () => {
    resetConversionPoolForTesting();
    await expect(shutdownConversionPool()).resolves.toBeUndefined();
  });

  it('keeps the drain budget well above the slowest conversion', () => {
    expect(POOL_CLOSE_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('runs Notion conversions in the background lane keyed by owner', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    const runTask = vi
      .spyOn(ConversionProcessPool.prototype, 'runTask')
      .mockResolvedValue(undefined);
    try {
      await runConversion({ owner: '42' } as ConversionWorkerRequest);
      expect(runTask).toHaveBeenCalledWith(
        { type: 'conversion', request: { owner: '42' } },
        undefined,
        { kind: 'background', owner: '42' }
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  // Credit-paid upload jobs wait for holds inside their child, and they run
  // in the upload lane, which has no cap of its own; the guard's wait ceiling
  // (CREDIT_HOLD_WAIT_MAX_MS) is what bounds how long one holds a child.
  it('runs a credit-paid upload job in the upload lane, like every upload', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    const runTask = vi
      .spyOn(ConversionProcessPool.prototype, 'runTask')
      .mockResolvedValue({ ok: true, packages: [], warnings: [] });
    try {
      await runUploadGeneration({
        paying: false,
        files: [],
        boughtCredits: true,
        userId: 42,
        enqueuedAt: 0,
      } as unknown as UploadGenerationTask);
      expect(runTask).toHaveBeenCalledTimes(1);
      expect(runTask.mock.calls[0][2]).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('runs a chat Word conversion in the chat lane of its owner under its own limits', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    const runTask = vi
      .spyOn(ConversionProcessPool.prototype, 'runTask')
      .mockResolvedValue('<p>converted</p>');
    const data = Buffer.from('word bytes');
    try {
      await expect(runDocxToHtml(data, 7, 1_000)).resolves.toBe(
        '<p>converted</p>'
      );
      expect(CHAT_DOCX_RUN_LIMIT_MS).toBe(30_000);
      expect(CHAT_DOCX_RSS_HEADROOM_BYTES).toBe(512 * 1024 * 1024);
      expect(runTask.mock.calls).toEqual([
        [
          {
            type: 'docx-html',
            data,
            maxHtmlChars: 1_000,
            rssHeadroomBytes: CHAT_DOCX_RSS_HEADROOM_BYTES,
          },
          undefined,
          { kind: 'chat-docx', owner: '7' },
          CHAT_DOCX_RUN_LIMIT_MS,
        ],
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects a chat Word conversion whose child answers with something other than HTML text', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    vi.spyOn(ConversionProcessPool.prototype, 'runTask').mockResolvedValue({
      not: 'html',
    });
    try {
      await expect(
        runDocxToHtml(Buffer.from('word bytes'), 7, 1_000)
      ).rejects.toThrow(TypeError);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses work that arrives once the drain has begun with the termination error', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    const runTask = vi
      .spyOn(ConversionProcessPool.prototype, 'runTask')
      .mockResolvedValue(undefined);
    let finishDrain: (() => void) | undefined;
    const shutdown = vi
      .spyOn(ConversionProcessPool.prototype, 'shutdown')
      .mockReturnValue(
        new Promise<void>((resolve) => {
          finishDrain = resolve;
        })
      );
    try {
      await runConversion({ owner: '42' } as ConversionWorkerRequest);
      const draining = shutdownConversionPool({ timeoutMs: 10 });

      await expect(
        runConversion({ owner: '43' } as ConversionWorkerRequest)
      ).rejects.toThrow(WORKER_TERMINATION_MESSAGE);
      expect(runTask).toHaveBeenCalledTimes(1);
      expect(describeConversionPool()).not.toBeNull();

      finishDrain!();
      await draining;
      expect(shutdown).toHaveBeenCalledWith(10);
      expect(describeConversionPool()).toBeNull();
      await expect(
        runConversion({ owner: '44' } as ConversionWorkerRequest)
      ).rejects.toThrow(WORKER_TERMINATION_MESSAGE);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses work after a shutdown that found no pool to drain', async () => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    const runTask = vi
      .spyOn(ConversionProcessPool.prototype, 'runTask')
      .mockResolvedValue(undefined);
    try {
      await shutdownConversionPool();
      await expect(
        runConversion({ owner: '42' } as ConversionWorkerRequest)
      ).rejects.toThrow(WORKER_TERMINATION_MESSAGE);
      expect(runTask).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('exposes the V8 old-gen cap for the extractor to size under', () => {
    expect(MAX_OLD_GENERATION_SIZE_MB).toBe(1024);
  });
});
